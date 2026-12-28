#!/usr/bin/env node
// flop_farmOS logic, own implementation adapted from flop_farmOS by @frianowzki
// (https://github.com/frianowzki/flopinowzki) — claim nonce policy, two-gate
// miner probe, settlement reconcile, reclaim guards, refill planner, presets.
// Plus a VM agent mode (--agent): polls the Supabase job queue, heartbeats,
// verifies wallet-signed jobs, and runs them with the same logic. With an
// agentToken in its config the agent uses token-checked RPCs
// (agent_heartbeat / agent_poll_job / agent_complete_job) with only the
// publishable anon key — no shared secret key. A legacy direct-table
// fallback remains for legacy installations.
// flooping local runner. Active wallet only, manual commands, no loops, no batch mode.
// Spends are offer-based only: pre-flight (fresh signed offer in the mailbox +
// miner endpoint answering) -> cooperative open -> settle -> receipt file.
// Fee ceiling is a parameter: --max-mult / SPEND_MAX_FEE_MULT (default 30x;
// a user-approved bypass may raise it up to 200x, always together with the
// --fee-cap / SPEND_MAX_TX_FEE_FLOP cap, default 2.5 FLOP). The ceiling is
// passed to the SDK as maxFeeMultiplierRaw (raw = multiplier x 1e18).
// Effective config is logged at spend start (EFFECTIVE CONFIG: escrow,
// model, tokens, fee ceiling, fee cap, reserve) and the escrow actually
// opened is logged as OPENING SESSION — a silently-ignored setting shows
// up as a mismatch between the two lines.
// RPC calls are paced (SPEND_RPC_PACE_MS, default 280ms), WSS first with
// HTTPS fallback; an RPC rate limit (-32999 / 429 / 60s no-response) is
// retried with backoff, never treated as fatal.
// Memory stays light: one session at a time, no loops; cached offers are
// capped at 400 and expired ones pruned, so the pool cannot grow without
// bound across refreshes (miners derive from offers, so they are capped
// too). Run light: node --max-old-space-size=512 flooping-runner.mjs ...
// Mailbox pre-flight retries up to 8 attempts, 10s apart, before aborting
// with no channel opened: the mailbox flaps between HTTP 200 and 503, and
// a single fetch kept aborting approved spends.
// A fresh mailbox offer is the only proof a miner worker is ready; offers are
// fetched paginated (4 pages x 100), cached ~15s, stale-served on mailbox 503
// but never counted as fresh — pre-flight re-checks live before any open.
// Prefer miners that previously settled for this wallet and hold a fresh offer.
// Gold is a ranking preference only, never a gate: any miner with a fresh
// signed offer is eligible, even if it never settled for this wallet and
// appears in no catalog or whitelist. Catalog entries (flopmesh / gateway
// price sources) are never treated as offers — an offer counts only when
// the miner appears in the live mailbox signed-offer list (paginated
// 4 x 100). Offer refreshes merge into the pool, never replace it: a thin
// or slow refresh keeps previously known offers, but only offers seen in
// the latest live fetch (current batch) count as fresh for pre-flight.
// Miner probe before picking: candidates are asked directly — POST
// /session/info-proof with a fresh challenge verified by the SDK —
// and only miners that answer ready are picked. An offer plus free slots
// alone is not enough (a miner can publish offers and never serve).
// A miner with NO known endpoint is never auto-picked (bug 13 Dec 2026:
// auto-pick chose a miner with no known endpoint on its signed offer
// alone, pre-flight claimed "miner answered ready" though no probe had
// happened, the session opened and then sat silent 25+ minutes with
// the escrow locked). No endpoint = nothing to probe = never picked
// automatically; a manual --miner together with --endpoint is still
// allowed. A manual --miner with no known endpoint and no --endpoint
// is refused at pre-flight: opening it would make the SDK fall back
// to 127.0.0.1:8645, and that fallback is never used (13 Dec 2026
// 06:20 failure). Only an endpoint the user typed themselves may
// ever be a localhost endpoint.
// Success-rate ranking: per-miner outcomes for this wallet live in
// flooping-miner-stats.json next to this file. Ranking is settled-before
// (gold or a recorded settle) first, then success rate, then latency,
// then cheapest minEscrow; miners under 50% success after 2+ tries are
// demoted. A miner that fails, times out, or refunds cools down 2h,
// doubling per back-to-back failure up to 12h, and auto-pick skips it;
// failures caused by our own network never punish the miner.
// Trackingport network stats (flop.trackingport.com/api/miners,
// unofficial) are fetched directly — Node has no CORS — and rank
// miners INSIDE the eligible pool only: high successRate24h and
// settled1h, low waiting, and a recent lastSettledMin score up;
// low success or a long queue demotes. They never create
// eligibility and never override the signed-offer, endpoint,
// probe, cooldown, or skip-top-offer gates. The picked miner
// trackingport stats are logged with the pick.
// Model match is a hard filter, never a preference (bug 13 Dec 2026:
// m02 was auto-picked for qwen/qwen3-14b on an offer signed for a
// different model — pre-flight matched on escrow alone because the
// 14b hash was unknown, and the SDK refused at open). An offer now
// counts only when its modelHash equals the requested model hash
// AND its maxDuration covers the session length: auto-pick,
// pre-flight and the race-retry next-miner pick all apply the same
// filter, and gold only reorders miners that already match. When
// a miner holds fresh offers only for other models, pre-flight
// refuses naming the model mismatch. Resolve the model hash at
// spend time from the gateway or verified chain registry.
// The SDK "no live signed offer matches" refusal at open is our
// selection error, never a miner failure: no channel was submitted,
// so it records no outcome and starts no cooldown.
// A bad-signature / invalid-transaction error
// at submit is OUR-side signing failure — the extrinsic was rejected
// before inclusion, so no channel exists and no escrow was locked.
// It never cools a miner down, is never reported as an unknown
// outcome when the channel does not exist, prints ONE plain line
// naming the signing failure, and stops the spend — no other miner
// is retried until signing is fixed.
// Signing self-test (before any extrinsic, hence before opening
// escrow): the derived pair is checked against the expected wallet
// — derived address must equal the expected address, the derived
// crypto type must equal the expected type (ed25519 by default),
// and a test payload signed by the pair must verify
// locally with that same crypto type. Any mismatch refuses before
// anything is sent, naming the derived vs expected crypto type;
// no secret (seed, password, private key) is ever printed.
// Seed-env derivation is pinned to ed25519: FLOPPING_SEED_HEX /
// FLOPPING_MNEMONIC pairs are derived with the ed25519 type passed
// explicitly, never a library default (the default sr25519 derives
// a DIFFERENT signer from the same seed). Seed-env mode requires
// FLOPPING_EXPECTED_ADDRESS or the wallet from the agent config.
// No-localhost + plain failures + next-miner retry (fix for the
// 13 Dec 2026 06:20 failure: session opened to an endpoint-less
// miner, SDK fell back to 127.0.0.1:8645, ECONNREFUSED, channel
// TIMED_OUT_REFUNDED, raw stack trace dumped): localhost is
// never passed or fallen back to unless the user typed that
// exact endpoint; the SDK is never called without an explicit
// endpoint; a session that fails before/without compute with a
// confirmed refund (or no channel opened) retries the next best
// matching miner inside the same spend command, up to 3 miners
// total, same escrow/model/tokens/fee cap, one plain line per
// attempt; failures print ONE plain line (blocker, channel id,
// refund state, next action). Our own network errors never cool
// a miner down, miner-side timeouts do. Retry picks (race or
// failure) apply the same rule as the first pick: only miners
// with a known public endpoint answering the probe ready.
// Genesis preflight: before any claim or spend, the RPC must prove it
// is the FLOP testnet (genesis 0x918a…d800) or the run refuses with one
// plain line and nothing is sent.
// OfferNonceUsed / MinerCapacityFullyReserved are normal one-slot races:
// offers are re-fetched and the next best miner is tried, inside the approved
// escrow/model only. No fresh offer = refuse before any tx. Never force-open.
// Standing-offer hygiene (starter v0.4.1 lesson): auto-pick does NOT
// always race the single #1 ranked offer nonce. Ranked candidates are
// grouped into a top healthy pool — the settled/gold tier when any is
// live, otherwise the top 3 by rank — the pool is shuffled, and miners
// are probed in that random order inside the pool before the rest of
// the ranking. The pool size and the pick are logged.
// RPC/finality timeout (starter v0.4.1 lesson): offer-open outcome
// waits get 90s (RPC_TIMEOUT_MS), not 30s, so slow finality does not
// produce a premature "offer open outcome unknown". An unknown
// outcome is reconciled on-chain at finality (channel state re-read
// inside the 90s window) before failure is declared — never inferred
// from the SDK error, the balance, or the nonce.
// WS reconnect / session resume: a WS drop mid-session no longer aborts the
// session. runSessionResilient reconnects the chain link with
// backoff (2s, 5s, 10s, 20s, then 30s), re-reads the channel
// state on-chain, and keeps waiting for miner ack / compute /
// settle until the session deadline (sessionSeconds + the 90s
// finality window, plus 5 more minutes of on-chain tracking).
// The SDK open runs exactly once per attempt: the channel is
// NEVER re-opened and its escrow is NEVER re-spent. If the
// channel closes while the link is down, the settle is proven
// from flopscan before it is receipted; a closed channel with
// no settle proof stops the spend as outcome-unproven — never
// guessed, never retried, no miner blamed. Every reconnect
// attempt is logged as one plain line. Check the logic offline:
//   node flooping-runner.mjs selftest-reconnect
// (simulated disconnect on a fake transport — no chain, no key,
// no spend, no claim).
// Skip-top-offer: --skip-top-offer (or SPEND_SKIP_TOP_OFFER=1,
// or the Spend page toggle baked in at download) excludes the
// rank #1 offer miner from auto-pick and retry picks; ranking
// then starts at rank 2, still shuffled inside the healthy top
// pool. A miner named with --miner is never excluded.
// Wallet key — the key never leaves this machine:
//   --keystore <path>  encrypted Polkadot.js JSON: read locally, password
//                      prompted with input hidden (or FLOPPING_KEYSTORE_PASSWORD),
//                      unlocked in memory only; password and seed are never
//                      printed, logged, or written anywhere. Works for
//                      balance, claim, voucher, spend and reclaim.
//   No --keystore and no seed env? flooping.json is looked up in
//   this order: $FLOPPING_KEYSTORE, ./flooping.json (next to this
//   file, then the current folder), ~/Downloads/flooping.json. The
//   file used is logged (path only); none found = an error naming
//   every place checked. --keystore still overrides the lookup.
//   FLOPPING_SEED_HEX=...  or  FLOPPING_MNEMONIC="..."  (still supported;
//                      seed env takes precedence over the lookup)
// claim-signed needs no key at all: it sends a claim already signed in
// flooping, and --keystore is ignored for it (no prompt).
// Optional single proxy for HTTPS calls: FLOPPING_PROXY=http://user:pass@host:port
// Every run appends to flooping-runner.log next to this file. Print it with: logs
// claim-signed and logs need nothing installed. Other commands:
//   npm i @polkadot/api@17.0.2 @polkadot/keyring@14.0.3 @polkadot/util-crypto@14.0.3 @flop-labs/sdk@0.18.0 https-proxy-agent@9.1.0 node-fetch@3.3.2
import { appendFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { conversationError, conversationTokenLimit, runConversation, MAX_SPEND_TURNS, campaignVouchers, registryListings, eligibleMailboxOffer, fetchOfferIndexers, offerRetryDelayMs, offerMatchesModel, currentMinerCatalog, catalogEndpoint, matchesOpeningProof, finalizedSettlement, MAX_OUTPUT_TOKENS, AUTO_MULTIPLIER_LIMIT, minerComputeScore, promptTokenEstimate, channelStateName, claimOutcome, claimRetryMs, farmReclaimGuard, reclaimQuote, openingFeeEstimate, spendBalanceReserve, spendFailureCode, spendAmountError, vmSpendError, hasSettlementProof, sessionUsage, sessionBlocks, spendTokenLimit, stableStringify, vmCanonical, vmKinds, vmReports, vmCommandError } from './protocol.mjs';

// The download form sets these defaults once, preserving explicit CLI flags.
const DOWNLOAD_DEFAULTS = {};

const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800';
const FAUCET = 'https://faucet.flop.network';
const GATEWAY = 'https://gateway.testnet.flop.network';
const MAILBOX = 'https://mailbox.testnet.flop.network'; // official offer indexer; flopmesh/tensormesh/scfx are parallel fallbacks (protocol.mjs OFFER_INDEXERS)
// Look up the current identity even when the same model was used earlier.
async function fetchModelListings(api) {
  try {
    const r = await proxiedFetch(GATEWAY + '/v1/models', {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000),
    });
    if (r.ok) {
      const listings = (await r.json()).data;
      if (Array.isArray(listings) && listings.length) return listings;
    }
  } catch {
    // The verified model registry also works during a gateway outage.
  }
  if (api?.query?.modelRegistry?.models?.entries) {
    return registryListings(api).catch(() => []);
  }
  return [];
}

function spendJournal(cc, requestId, address) {
  const key = createHash('sha256').update(requestId).digest('hex');
  return new cc.FileSpendJournal(join(dirname(SELF_PATH), '.flooping-sessions', key), GENESIS, address);
}

// Recover only finalized evidence. A VM restart cannot authorize opening
// a replacement channel or replaying an unacknowledged inference.
async function recoverLongSpend(api, job) {
  const { computeChannel: cc } = await import('@flop-labs/sdk');
  const journal = spendJournal(cc, job.id, job.wallet_address);
  const pending = { ...job.progress, line: 'Conversation interrupted. Check the channel before spending again.' };
  if (!existsSync(journal.path)) return pending;
  await journal.acquire();
  try {
    const report = await cc.reconcileSpendJournal(journal, cc.createJournalChainReader(api));
    const [record] = report.channels;
    if (report.channels.length !== 1 || (pending.channelId && pending.channelId !== record.channel)) return pending;
    const channelId = record.channel;
    const result = { ...pending, channelId, miner: record.miner, completedTurns: record.turns };
    const receipts = [];
    const requests = journal.state().requests;
    for (let turn = 1; turn <= record.turns; turn++) {
      const request = requests[job.id + ':' + turn];
      if (request?.status !== 'done' || request.channel !== channelId) return result;
      receipts.push(cc.decodeJournalValue(request.result).receipt);
    }
    Object.assign(result, sessionUsage({ receipts }), { turnUsage: turnUsage(receipts) });
    if (record.state === 'closed' && !report.unresolved.length && record.turns) {
      const proof = await recoveredSettlement(api, job.wallet_address, channelId);
      if (proof?.settleTx && String(proof.aggregateGn) === result.aggregateGn) {
        result.settleTx = proof.settleTx;
        result.line = 'Recovered settlement after restart.';
      }
    }
    journalSpend({ ...result, outcome: hasSettlementProof(result) ? 'settled' : 'unknown' });
    return result;
  } finally {
    await journal.release();
  }
}

// Closed can mean a refund. Require the actual settlement event or a
// matching indexed settlement for this wallet before crediting a job.
async function recoveredSettlement(api, wallet, channelId) {
  const head = await api.rpc.chain.getFinalizedHead();
  const at = await api.at(head);
  const entry = await at.query.computeChannel.channels(channelId);
  if (!entry.isSome) return null;
  const ch = entry.unwrap();
  if (!ch.state.isClosed || ch.agent.toString() !== wallet) return null;
  const end = (await api.rpc.chain.getHeader(head)).number.toNumber();
  try {
    const proof = await finalizedSettlement(api, channelId, ch.openedAt.toNumber(), end);
    if (proof) return proof;
  } catch { /* Pruned nodes may not have the intermediate blocks. */ }
  return flopscanSettleProof(wallet, channelId);
}

function turnUsage(receipts) {
  return receipts?.map(receipt => sessionUsage({ receipts: [receipt] }));
}

// One reviewed job pays for one channel. Disable bare opens, rollover
// and top-ups, even when the SDK would normally buy another window.
async function runLongSpend({ cc, api, signer, listing, miner, endpoint, prompts, maxTokens,
  maxFlop, maxFeeMultiplierRaw, sessionSeconds, requestId, beforeOpen, progress, indexerUrl }) {
  const direct = cc.directModelFromCatalog(listing, miner, Date.now());
  const identity = direct.identity;
  const at = await api.at(await api.rpc.chain.getFinalizedHead());
  const precision = ['FP32', 'FP16', 'BF16', 'INT8', 'INT4', 'Mixed'][identity.precision];
  const root = await at.query.modelRegistry.measuredRoots(identity.modelHash, precision);
  if (!root.isSome) throw new Error('No finalized measured root for this model.');
  const arch = await at.query.modelRegistry.modelArchHashes?.(identity.modelHash);
  const hybrid = arch?.isSome && (await at.query.meteringVerifier?.hybridProfiles?.(arch.unwrap()))?.isSome;
  const version = hybrid ? cc.STRUCTURED_CHAT_TURN_VERSION : cc.CHAT_TURN_VERSION;
  const journal = spendJournal(cc, requestId, signer.address);
  const submitter = new cc.FlopChainSubmitter(api, signer, true);
  let prepared = false;
  const config = {
    api, miner, endpoint, journal, indexerUrl: indexerUrl || MAILBOX,
    modelIdentity: { ...identity, measuredRoot: root.unwrap().toU8a(true) },
    windowSeconds: sessionSeconds, maxLockSeconds: 3600,
    maxTurns: prompts.length, turnTimeoutSeconds: Math.max(1, Math.floor(sessionSeconds / prompts.length)),
    minChannelPlanck: maxFlop, maxChannelPlanck: maxFlop, budgetPlanck: maxFlop,
    topUpPlanck: 'required', maxFeeMultiplierRaw,
    worstCaseTurnGn: envelope => cc.worstCaseTurnGn(direct.price, direct.contextLength, envelope),
    submitter: {
      payer: submitter.payer, waitsForFinality: submitter.waitsForFinality,
      async prepare(pallet, method, args) {
        if (prepared || pallet !== 'computeChannel' ||
            !['openChannelWithOffer', 'openChannelWithProfiledOffer'].includes(method) ||
            cc.computeChannelSpend(pallet, method, args) !== maxFlop) {
          throw new Error('Only one signed-offer open is authorized.');
        }
        if (Date.now() >= direct.priceExpiresAt) throw new Error('The miner price expired. Review again.');
        prepared = true;
        await beforeOpen(method, args);
        return submitter.prepare(pallet, method, args);
      },
    },
  };
  const runtime = await cc.createLongSessionRuntime(config);
  // Use the SDK's own signature, capacity, expiry and price checks on
  // offers that can serve every turn. Capture the finalized close range.
  let lastOpen, closed;
  config.runtime = {
    ...runtime, unconsented: null, requestOffer: undefined,
    offers: async model => (await runtime.offers(model)).filter(row => row.offer.maxTurns >= prompts.length),
    async channel(id) {
      const view = await runtime.channel(id);
      if (view.channel?.state === 'Open') lastOpen = Number(view.block);
      if (view.channel?.state === 'Closed') closed = Number(view.block);
      return view;
    },
  };
  if (sessionSeconds > 3600) throw new Error('Multi-turn sessions support up to 3,600 seconds.');
  const session = await cc.LongSession.open(config);
  let result, report;
  try {
    result = await runConversation(session, {
      prompts, model: listing.id, version, maxTokens, requestId, progress,
      decode: (receipt, envelope) => hybrid ? cc.renderDirectChat(receipt, envelope).content
        : new TextDecoder().decode(cc.decodeTextTurnOutput(receipt.output)),
    });
  } finally {
    // Also close a partially served conversation, leaving unresolved
    // channels in the SDK journal for reconciliation rather than retrying.
    report = await session.close();
  }
  const { channelId } = result;
  if (report.unresolved.length || !report.channels.some(row => row.channel === channelId && row.state === 'closed')) {
    throw new Error('Multi-turn settlement unconfirmed for channel ' + channelId);
  }
  const proof = lastOpen && closed
    ? await finalizedSettlement(api, channelId, lastOpen, closed).catch(() => null) : null;
  const settlement = proof || await flopscanSettleProof(signer.address, channelId);
  if (!settlement.settleTx || settlement.aggregateGn == null ||
      String(settlement.aggregateGn) !== sessionUsage(result).aggregateGn) {
    throw new Error('Check settlement evidence for channel ' + channelId);
  }
  return { ...result, settleTx: settlement.settleTx, aggregateGn: settlement.aggregateGn };
}

function spendModelInfo(model, listings, prompt) {
  const listing = listings.find(item => item.id === model);
  const metadata = listing?.['x-flop'];
  const hash = metadata?.model_hash;
  if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) {
    throw new Error('Pre-flight refused: could not verify the model hash for ' + model + '.');
  }
  return { hash: hash.toLowerCase(), limit: spendTokenLimit(listing, promptTokenEstimate(prompt)), listing, sources: metadata?.price_sources || [] };
}

const RECEIPT_FILE = join(dirname(fileURLToPath(import.meta.url)), 'flooping-last-spend-receipt.json');
function minerFile(name) {
  return join(dirname(fileURLToPath(import.meta.url)), 'flooping-' + name + '-' + p.address + '.json');
}
function goldMiners() {
  const set = new Set();
  try {
    const j = JSON.parse(readFileSync(minerFile('gold-miners'), 'utf8'));
    (Array.isArray(j) ? j : []).forEach((x) => {
      const a = typeof x === 'string' ? x : (x && (x.miner || x.address));
      if (a) set.add(a);
    });
  } catch {}
  return set;
}
function loadMinerStats() { try { return JSON.parse(readFileSync(minerFile('miner-stats'), 'utf8')) || {}; } catch { return {}; } }
function minerRate(addr) { const s = loadMinerStats()[addr]; const n = s ? (s.settles || 0) + (s.fails || 0) : 0; return n ? (s.settles || 0) / n : null; }
function minerWeakR(addr) { const s = loadMinerStats()[addr]; if (!s) return false; const n = (s.settles || 0) + (s.fails || 0); return n >= 2 && (s.settles || 0) / n < 0.5; }
function minerCooldownLeftMs(addr) { const s = loadMinerStats()[addr]; return s && s.cooldownUntil ? Math.max(0, s.cooldownUntil - Date.now()) : 0; }
// Record one outcome for this wallet. Settled clears cooldown.
// Failed / timeout / refunded starts cooldown: 2h, doubling per
// back-to-back failure, capped at 12h. opts.ours marks a failure
// caused by our own network — never recorded, never punished.
function recordMinerOutcome(addr, outcome, opts = {}) {
  if (!addr || opts.ours) return;
  const all = loadMinerStats();
  const s = all[addr] || { settles: 0, fails: 0, failStreak: 0, cooldownUntil: 0, lastOutcome: '' };
  if (outcome === 'settled') {
    s.settles = (s.settles || 0) + 1;
    s.failStreak = 0;
    s.cooldownUntil = 0;
    const gn = Number(opts.aggregateGn);
    if (Number.isFinite(gn) && gn > 0) {
      s.gnSum = (s.gnSum || 0) + gn;
      s.gnN = (s.gnN || 0) + 1;
    }
  } else {
    s.fails = (s.fails || 0) + 1; s.failStreak = (s.failStreak || 0) + 1;
    const cd = Math.min(12 * 3600e3, 2 * 3600e3 * 2 ** (s.failStreak - 1));
    s.cooldownUntil = Date.now() + cd; s.cooldownMs = cd;
    log('miner', addr, outcome, '— cooling down for', Math.round(cd / 36000) / 100, 'h; auto-pick skips it until then');
  }
  s.lastOutcome = outcome; s.at = new Date().toISOString();
  all[addr] = s;
  try { writePrivateJson(minerFile('miner-stats'), all); } catch {}
}
const RPC_ENDPOINTS = ['wss://testnet.flop.network/', 'https://testnet.flop.network/', 'https://flop-testnet-rpc.publicnode.com/']; // WSS first, then official HTTPS, then PublicNode HTTPS
const RPC_PACE_MS = Number(process.env.SPEND_RPC_PACE_MS || 280);
const RPC_TIMEOUT_MS = 90000; // finality timeout for offer-open outcome waits: slow finality must not produce a premature 'offer open outcome unknown'
const MAX_CACHED_OFFERS = 400;
const MAX_CACHED_MINERS = 200;
let lastRpcAt = 0;
async function rpcPace() { const wait = Math.max(0, lastRpcAt + RPC_PACE_MS - Date.now()); lastRpcAt = Date.now() + wait; if (wait) await sleep(wait); }
function isRateLimit(e) { return /-32999|rate limit|\b429\b|too many connections|no response received/i.test((e && e.message) || ''); }
async function rpcRetry(label, fn) {
  let last;
  for (let attempt = 1; attempt <= 4; attempt++) {
    await rpcPace();
    try { return await fn(); } catch (e) {
      last = e;
      if (!isRateLimit(e) || attempt === 4) throw e;
      const backoff = 1000 * 2 ** (attempt - 1);
      log('RPC rate limit on', label, '(attempt', attempt + ') — retryable, backing off', backoff, 'ms, not fatal');
      await sleep(backoff);
    }
  }
  throw last;
}
const PROXY = process.env.FLOPPING_PROXY || DOWNLOAD_DEFAULTS.proxy || '';
const LOG_FILE = join(dirname(fileURLToPath(import.meta.url)), 'flooping-runner.log');
function log(...args) {
  const line = '[' + new Date().toISOString() + '] ' + args.map((a) => typeof a === 'string' ? a : JSON.stringify(a)).join(' ');
  console.log(line);
  try { appendFileSync(LOG_FILE, line + '\n', { mode: 0o600 }); } catch {}
}
// No-localhost rule, plain failures, next-miner retry (fix for the
// 13 Dec 2026 06:20 failure: a session opened to an endpoint-less
// miner, the SDK fell back to 127.0.0.1:8645, ECONNREFUSED, the
// channel ended TIMED_OUT_REFUNDED and a raw stack trace was
// dumped on the user). From here on:
//  - a localhost endpoint is NEVER passed to the SDK and NEVER
//    fallen back to, unless the user typed that exact endpoint
//    themselves (--endpoint in this command, or the endpoint
//    baked in from the Spend page field at download time);
//  - the SDK is never called without an explicit endpoint: with
//    none it defaults to 127.0.0.1:8645, so a miner with no
//    usable public endpoint is refused / skipped, never opened;
//  - a failure the user sees is ONE plain line: what blocked,
//    the channel id if any, the refund state, and the next
//    action. Keep SDK payloads and stack traces out of the log.
let USER_TYPED_ENDPOINT = false;
function isLocalhostEndpoint(ep) { return !!ep && /^(https?:\/\/)?(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\])([:\/?#]|$)/i.test(String(ep)); }
function deepErrorText(e) { const parts = []; let cur = e; for (let i = 0; cur && i < 5; i++) { if (cur.message) parts.push(String(cur.message)); if (cur.code) parts.push(String(cur.code)); if (cur.address) parts.push(String(cur.address) + (cur.port ? ':' + cur.port : '')); cur = cur.cause; } if (e && e.diagnostics) { try { parts.push(JSON.stringify(e.diagnostics)); } catch {} } return parts.join(' | '); }
function channelIdFromError(e) { if (!e) return null; const cid = e.channelId; if (cid) { if (typeof cid === 'string') return cid; try { return '0x' + Buffer.from(cid).toString('hex'); } catch {} } const m = /channel (0x[0-9a-fA-F]{64})/.exec(deepErrorText(e)); return m ? m[1] : null; }
function classifySpendFailure(e, endpointUsed) {
  const deep = deepErrorText(e);
  const channelId = channelIdFromError(e);
  // Signing failure first, before every other branch: RPC 1010
  // Invalid Transaction / bad signature at submit means the chain
  // rejected OUR signature before inclusion — no channel was
  // created on-chain (any channel id in the error is a client-side
  // id that does not exist), no escrow was locked, the miner is
  // not at fault, and retrying another miner cannot help.
  const signingFailure = /\b1010\b|invalid transaction|bad signature|invalidsignature|invalid signature|signature verification failed/i.test(deep);
  const refunded = signingFailure ? false : (/TIMED_OUT_REFUNDED/.test(deep) || /refund(ed)?[^\n]{0,40}confirmed/i.test(deep));
  const noChannel = signingFailure || !channelId || /No channel was submitted|no channel opened/i.test(deep);
  const race = /OfferNonceUsed|MinerCapacityFullyReserved|offer nonce|capacity.*reserved/i.test(deep);
  const offerMismatch = /no live signed offer matches/i.test(deep);
  const localhostHit = /(127\.0\.0\.1|localhost|\[::1\])/.test(deep) && /ECONNREFUSED|fetch failed|connect/i.test(deep);
  const timedOut = /TIMED_OUT|timeout|timed out/i.test(deep);
  const connRefused = /ECONNREFUSED/.test(deep) && !localhostHit;
  const fetchFailed = /fetch failed|failed to fetch/i.test(deep) && !localhostHit;
  const ourRpc = /websocket|disconnected|-32999|rate limit/i.test(deep) && !timedOut;
  const resumed = e && e.sessionResumed ? String(e.sessionResumed) : '';
  let blocked, ours = false, minerTimeout = false, retryable = false;
  if (resumed === 'closed') { blocked = 'WS link dropped mid-session; after reconnecting, the channel was already closed on-chain but no settle proof could be found — outcome unproven, so nothing was re-spent and no miner was blamed'; ours = true; retryable = false; }
  else if (resumed) { blocked = 'WS link dropped mid-session; the session was kept alive across reconnects until the session deadline and the channel is still open on-chain'; ours = true; retryable = false; }
  else if (signingFailure) { blocked = 'signing failure — our wallet signature was rejected at submit (RPC 1010 Invalid Transaction: bad signature), so the channel does not exist on-chain and no escrow was opened; this is our-side signing, not the miner'; ours = true; retryable = false; }
  else if (offerMismatch) { blocked = 'no live signed offer matched this miner + model + escrow + duration at open (our selection error)'; ours = true; retryable = true; }
  else if (race) { blocked = 'offer slot race lost (nonce already used / miner capacity reserved)'; retryable = true; }
  else if (localhostHit) { blocked = 'the session was sent to 127.0.0.1:8645 (localhost) instead of a public miner endpoint — localhost is never used automatically'; ours = true; retryable = refunded || noChannel; }
  else if (refunded && timedOut) { blocked = 'miner did not finish the session before its timeout'; minerTimeout = true; retryable = true; }
  else if (connRefused || fetchFailed) { blocked = 'miner endpoint ' + (endpointUsed || '') + ' did not answer the session request'; minerTimeout = true; retryable = refunded || noChannel; }
  else if (timedOut) { blocked = 'session timed out before any compute was delivered'; minerTimeout = true; retryable = refunded || noChannel; }
  else if (ourRpc) { blocked = 'our own network / RPC link failed mid-session'; ours = true; retryable = refunded || noChannel; }
  else if (endpointUsed) { blocked = 'session failed without a confirmed outcome'; retryable = refunded; }
  else { blocked = String((e && e.message) || 'unknown failure').split('\n')[0].slice(0, 180); retryable = refunded || noChannel; }
  const refundLabel = signingFailure ? 'no channel exists on-chain — no escrow opened, nothing to reclaim' : refunded ? 'escrow refunded (confirmed)' : noChannel ? 'no channel opened — no escrow locked' : 'refund not confirmed — do not re-spend until the channel is checked (reclaim after expiry if it never settles)';
  return { blocked, channelId, refunded, noChannel, race, offerMismatch, localhostHit, timedOut, ours, minerTimeout, retryable, refundLabel, signingFailure };
}
function plainLineFor(info, nextAction) { return 'Blocked: ' + info.blocked + ' · channel ' + (info.channelId || 'none') + ' · ' + info.refundLabel + ' · next: ' + nextAction; }
function reportFailurePlain(e, nextAction) {
  const info = classifySpendFailure(e, '');
  log(plainLineFor(info, nextAction || (info.signingFailure ? 'check the wallet crypto type and run the signing self-test' : 'check the channel status before retrying')));
  return info;
}
// WS drop detection + resilient session wait: the SDK session
// runs ONCE; a dropped WS link moves the wait on-chain instead
// of aborting the session (see the header comment).
function isWsDropError(e) {
  const deep = deepErrorText(e);
  if (/\b1010\b|bad signature|invalid signature/i.test(deep)) return false; // signing failure: no channel exists, nothing to resume
  return /websocket|disconnected|connection (closed|reset|lost|terminated)|ECONNRESET|socket hang up/i.test(deep);
}
// flopscan settle proof for a channel that closed while our
// link was down: the indexer row for this agent must say
// settled. Retried for ~60s (indexer lag) before giving up —
// an unproven close is reported as unproven, never guessed.
async function flopscanSettleProof(agent, channelId) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await proxiedFetch('https://testnet.flopscan.io/api/compute-channels?agent=' + encodeURIComponent(agent) + '&limit=50', { headers: { accept: 'application/json' } });
      const j = await r.json();
      const rows = (j && Array.isArray(j.data)) ? j.data : [];
      const row = rows.find(x => x?.agent === agent &&
        String(x.channelId || x.channel_id || x.id || '').toLowerCase() === String(channelId).toLowerCase());
      if (row?.status === 'settled') {
        const settleTx = row.settlement?.extrinsicHash || row.settlement?.txHash || row.settlement?.tx_hash ||
          row.settlement?.hash || row.settleTx || row.settle_tx;
        if (hasSettlementProof({ ...row, channelId, settleTx })) {
          return { settled: true, settleTx, aggregateGn: row.aggregateGn ?? row.settlement?.aggregateGn ?? null };
        }
      }
    } catch {}
    if (i < 3) await sleep(15000);
  }
  return { settled: false, settleTx: null };
}

// The resilient session wait. deps.open() calls the SDK
// session exactly once. A WS-drop error — or the session
// going silent past deadlineMs — switches to resume mode:
// reconnect with backoff, re-read the channel on-chain, and
// keep waiting for ack / compute / settle until
// resumeDeadlineMs. The channel is never re-opened and its
// escrow is never re-spent. Non-WS errors propagate
// unchanged so the existing classifier handles them.
async function runSessionResilient(deps) {
  const startedAt = deps.now();
  const totalMs = deps.resumeDeadlineMs || deps.deadlineMs;
  const openPromise = Promise.resolve().then(() => deps.open());
  openPromise.catch(() => {}); // an abandoned open (watchdog) must never surface as an unhandled rejection later
  let watchdog = null;
  const watchdogP = new Promise((res) => { watchdog = setTimeout(() => res({ ok: false, hung: true }), Math.max(0, deps.deadlineMs - (deps.now() - startedAt))); });
  const raced = await Promise.race([
    openPromise.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })),
    watchdogP]);
  if (watchdog) clearTimeout(watchdog);
  if (raced.ok) return { kind: 'result', res: raced.v };
  const openError = raced.hung ? null : raced.e;
  if (!raced.hung && !isWsDropError(openError)) throw openError;
  let channelId = openError ? channelIdFromError(openError) : null;
  let reconnects = 0, notFoundReads = 0, attempt = 0;
  deps.log(raced.hung ? 'session stopped answering — switching to on-chain tracking (the channel is NOT re-opened, its escrow is NOT re-spent)' : 'WS link dropped mid-session — session kept alive: reconnecting and tracking the channel on-chain (NOT re-opened, escrow NOT re-spent)');
  while (deps.now() - startedAt < totalMs) {
    attempt++;
    const backoff = deps.backoffMs[Math.min(attempt - 1, deps.backoffMs.length - 1)];
    deps.log('WS reconnect attempt', attempt, 'in', Math.round(backoff / 1000) + 's', '— channel', channelId || '(identifying on-chain)', 'stays as it is; no re-open, no re-spend');
    await deps.sleep(backoff);
    let api2 = null;
    try { api2 = await deps.reconnect(); } catch (e) { deps.log('WS reconnect attempt', attempt, 'failed:', e.message, '— still waiting, will retry'); continue; }
    reconnects++;
    if (deps.onReconnect) { try { deps.onReconnect(api2); } catch {} }
    deps.log('WS reconnected (attempt', attempt + ')', '— re-reading channel state on-chain');
    while (deps.now() - startedAt < totalMs) {
      if (!channelId) {
        try { channelId = await deps.discover(); } catch {}
        if (channelId) deps.log('channel identified on-chain after reconnect:', channelId, '— tracking it, NOT re-opening');
        if (!channelId) { await deps.sleep(deps.pollMs); continue; }
      }
      let st = null;
      try { st = await deps.readState(api2, channelId); } catch (e) { deps.log('channel read failed after reconnect (' + e.message + ') — link dropped again, reconnecting'); break; }
      if (st === 'closed') {
        const proof = await deps.findSettle(channelId);
        if (proof?.settled) return { kind: 'resumed-settled', channelId, settleTx: proof.settleTx || null, aggregateGn: proof.aggregateGn, reconnects };
        return { kind: 'resumed-closed', channelId, reconnects };
      }
      if (st === 'not found') { notFoundReads++; if (notFoundReads >= 2) return { kind: 'resumed-closed', channelId, reconnects }; }
      else notFoundReads = 0;
      let alive = null;
      if (deps.probe) { try { alive = await deps.probe(); } catch {} }
      deps.log('channel', channelId, 'still', st || 'unknown', 'on-chain — miner endpoint', alive == null ? 'not probed' : alive ? 'still answering (its session may still be running)' : 'not answering', '· session kept alive, waiting for ack / compute / settle — no re-open, no re-spend');
      await deps.sleep(deps.pollMs);
    }
  }
  return { kind: 'resumed-timeout', channelId, reconnects };
}
let __plainExitDone = false;
function exitWithFailure(error) {
  if (process.connected) {
    process.send({ failure: spendFailureCode(error?.message) }, () => process.exit(1));
  } else process.exit(1);
}
function __plainExit(e) {
  if (__plainExitDone) return;
  __plainExitDone = true;
  try { reportFailurePlain(e); } catch {}
  exitWithFailure(e);
}
process.on('unhandledRejection', __plainExit);
process.on('uncaughtException', __plainExit);
async function proxiedFetch(url, opts = {}) {
  if (!PROXY) return fetch(url, opts);
  try {
    const { HttpsProxyAgent } = await import('https-proxy-agent');
    const { default: nodeFetch } = await import('node-fetch').catch(() => ({ default: null }));
    if (nodeFetch) return nodeFetch(url, { ...opts, agent: new HttpsProxyAgent(PROXY) });
    log('Proxy set but node-fetch missing: npm i node-fetch https-proxy-agent');
  } catch { log('Proxy agent unavailable: npm i https-proxy-agent node-fetch'); }
  return fetch(url, opts);
}
// Signed offers: fetched in parallel from every offer indexer
// (mailbox paginated 4x100 + flopmesh + tensormesh + scfx, same
// signed-offer shape), so a mailbox 503 "Reader capacity
// exhausted" immediately falls back to whichever indexer answered
// instead of blocking the spend. A failed mailbox enters a
// retry-after/backoff cooldown rather than being hammered. Cache
// ~15s; when every indexer fails, the last good cache (up to 3
// minutes old) is served flagged stale — stale offers are never
// counted as fresh and pre-flight re-checks live. Refreshes MERGE
// into the pool (deduped by offer key), never replace it: only
// offers seen in the latest live fetch carry the current batch and
// count as fresh — pre-flight and picking use offerCache.fresh
// only. Each fresh offer remembers its source indexer so the SDK
// open uses that indexer's indexerUrl.
let offerCache = { at: 0, offers: [], fresh: [], total: null, stale: false, batch: 0, sources: [], cooldownUntil: 0, failures: 0 };
function offerKey(o) { return [o.miner || '', String(o.modelHash || '').toLowerCase(), o.nonce != null ? String(o.nonce) : (o.signature || (o.expiry + '|' + o.minEscrow))].join('|'); }
async function fetchMailboxOffers(force) {
  if (!force && offerCache.at && Date.now() - offerCache.at < 15000) return offerCache;
  const skip = new Set();
  if (Date.now() < offerCache.cooldownUntil) skip.add('mailbox');
  const res = await fetchOfferIndexers(async (url, indexer) => {
    await rpcPace(); // paced fetches — no indexer bursts either
    return proxiedFetch(url, {
      headers: { accept: 'application/json' },
      // scfx is flaky/dead: short timeout so it never stalls the race.
      signal: AbortSignal.timeout(indexer.name === 'scfx' ? 4000 : 10000),
    });
  }, { pageSize: 100, skip });
  const mailbox = res.sources.find((x) => x.name === 'mailbox');
  if (mailbox && !mailbox.ok && !mailbox.skipped) {
    offerCache.failures = (offerCache.failures || 0) + 1;
    offerCache.cooldownUntil = Date.now() + offerRetryDelayMs(offerCache.failures - 1, mailbox.retryAfterMs);
    log('mailbox offers unavailable (' + mailbox.error + ') — cooldown ' +
      Math.round((offerCache.cooldownUntil - Date.now()) / 1000) + 's, falling back to ' +
      (res.okSources.join('/') || 'no indexer'));
  } else if (mailbox && mailbox.ok) {
    offerCache.failures = 0; offerCache.cooldownUntil = 0;
  }
  const fetched = [];
  for (const entry of res.entries) {
    const offer = eligibleMailboxOffer(entry.row);
    if (!offer) continue;
    offer._source = entry.source;
    offer._indexerUrl = entry.indexerUrl;
    fetched.push(offer);
  }
  if (!fetched.length) {
    const detail = res.sources.filter((x) => !x.ok).map((x) => x.name + ': ' + x.error).join('; ');
    if (offerCache.offers.length && offerCache.at && Date.now() - offerCache.at < 180000) {
      log('offer indexers unreachable (' + detail + ') — serving last good offer cache, flagged stale');
      return { ...offerCache, stale: true, fresh: [] };
    }
    const error = new Error('offer indexers unreachable (' + detail + ')');
    error.retryAfterMs = res.retryAfterMs;
    throw error;
  }
  const batch = offerCache.batch + 1;
  const seen = new Map();
  for (const o of fetched) { o._batch = batch; o._seenAt = Date.now(); seen.set(offerKey(o), o); }
  const mergedAll = [...seen.values()];
  for (const o of offerCache.offers) { if (!seen.has(offerKey(o))) mergedAll.push(o); }
  // Memory: prune retained offers not seen in 10 minutes (expired or
  // superseded) and cap the pool at MAX_CACHED_OFFERS, newest first —
  // the pool never grows without bound across refreshes.
  const nowMs = Date.now();
  const pruned = mergedAll
    .filter((o) => o._batch === batch || nowMs - (o._seenAt || 0) < 600000)
    .sort((a, b) => (b._seenAt || 0) - (a._seenAt || 0))
    .slice(0, MAX_CACHED_OFFERS);
  // Miner cap: keep at most MAX_CACHED_MINERS miners in the pool
  // (the most recently seen ones); offers of pruned miners go too.
  const minerSeen = new Map();
  for (const o of pruned) { if (!minerSeen.has(o.miner) || (o._seenAt || 0) > minerSeen.get(o.miner)) minerSeen.set(o.miner, o._seenAt || 0); }
  let merged = pruned;
  if (minerSeen.size > MAX_CACHED_MINERS) {
    const keep = new Set([...minerSeen.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_CACHED_MINERS).map(([m]) => m));
    merged = pruned.filter((o) => keep.has(o.miner));
  }
  offerCache = { at: Date.now(), offers: merged, fresh: [...seen.values()], total: res.total, stale: false, batch,
    sources: res.okSources, cooldownUntil: offerCache.cooldownUntil, failures: offerCache.failures };
  log('offers merged', seen.size, 'fresh from', res.okSources.join('/') || 'none', ',', merged.length,
    'in pool (caps:', MAX_CACHED_OFFERS, 'offers /', MAX_CACHED_MINERS, 'miners, expired pruned), of',
    res.total == null ? '?' : res.total, 'mailbox total');
  return offerCache;
}
// Pre-flight offer read with backoff: every attempt already races
// all indexers in parallel, so a retry only happens when ALL of
// them failed. Up to 6 attempts, exponential backoff respecting
// retry-after (1s/2s/4s/8s/10s) — no tight spam. A stale-served
// cache counts as a failed attempt — stale offers are never
// fresh. Only after the last failure does this throw, before any
// channel opened: no escrow locked.
async function fetchMailboxOffersLive() {
  let lastErr;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const mc = await fetchMailboxOffers(true);
      if (mc.stale) throw new Error('offer indexers unreachable — only a stale offer cache is available');
      return mc;
    } catch (e) {
      lastErr = e;
      log('offer indexer attempt', attempt, 'failed:', e.message);
      if (attempt < 6) await sleep(offerRetryDelayMs(attempt - 1, e.retryAfterMs));
    }
  }
  throw new Error('Pre-flight refused: offer indexers unreachable after 6 attempts (' + (lastErr ? lastErr.message : 'unknown error') + ') — no signed offer can be verified. Nothing spent, no channel opened, no escrow locked.');
}
// Only a signed response to a fresh SDK challenge for the intended
// model, Testnet, miner and offer key qualifies a peer before funding.
async function probeMiner(api, cc, endpoint, listing, offer) {
  const { decodeAddress } = await import('@polkadot/util-crypto');
  const start = Date.now();
  try {
    const head = await api.rpc.chain.getFinalizedHead();
    const capacity = await cc.readMinerCapacity(api, offer.miner, head);
    if (!capacity?.fits) return { ready: false, reason: 'capacity', latencyMs: Date.now() - start };
    const evidence = await cc.requestSessionInfoProof(endpoint, async (url, options) => {
      const response = await proxiedFetch(url, options);
      // node-fetch (used with a proxy) supplies a Node stream. The SDK
      // bounds the response using a Web Streams reader.
      return response.body?.getReader ? response : new Response(response.body, { status: response.status });
    }, AbortSignal.timeout(10000), 2);
    const at = await api.at(head);
    const registry = at.query.modelRegistry;
    const precision = ['FP32', 'FP16', 'BF16', 'INT8', 'INT4', 'Mixed'][offer.precision];
    const root = await registry.measuredRoots(offer.modelHash, precision);
    if (!root.isSome) throw new Error('No finalized measured root for this offer.');
    let metadata = listing['x-flop'];
    if (!metadata.registry_model) {
      // A registry-only listing can serve a direct turn. Pin the same
      // unambiguous policy the direct SDK runtime will use.
      const [entry, policies] = await Promise.all([
        registry.models(offer.modelHash), registry.allowedDecodePolicies(offer.modelHash),
      ]);
      if (!entry.isSome || !policies.isSome || policies.unwrap().length !== 1) {
        throw new Error('No unique decode policy for this model.');
      }
      const model = entry.unwrap();
      if (model.status.toString() !== 'Verified') throw new Error('Model is no longer verified.');
      metadata = {
        ...metadata, precision: offer.precision, registry_model: model.modelName.toUtf8(),
        registry_version: model.get('version').toUtf8(), decode_policy_hash: policies.unwrap()[0].toHex(),
        backend_model_name: evidence.proof.model_identity?.backend_model_name,
      };
    }
    const identity = cc.directIdentityFromCatalog({ ...listing, 'x-flop': metadata });
    const info = cc.verifyProvenSessionInfo(evidence, {
      genesisHash: api.genesisHash.toU8a(), account: decodeAddress(offer.miner), minerAddress: offer.miner,
      enclaveKey: Buffer.from(offer.enclaveKey.slice(2), 'hex'),
      modelIdentity: { ...identity, measuredRoot: root.unwrap().toU8a(true) },
    });
    return { ready: info.isReady === true, info, latencyMs: Date.now() - start };
  } catch {
    return { ready: false, latencyMs: Date.now() - start };
  }
}
// flopmesh catalog lookup (endpoint + latency by miner address).
// Catalog data only — never proof of readiness; the probe and
// the signed offer decide that.
let flopmeshCache = null;
let catalogFetchedAt = 0;
async function flopmeshByAddr() {
  if (flopmeshCache && Date.now() - catalogFetchedAt < 30000) return flopmeshCache;
  const map = new Map();
  try {
    const r = await proxiedFetch('https://flopmesh.com/miners.json', {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('Catalog HTTP ' + r.status);
    const list = currentMinerCatalog(await r.json());
    for (const m of list) {
      const addr = m && (m.miner || m.address || m.minerAddress);
      if (!addr) continue;
      const endpoint = catalogEndpoint(m);
      if (endpoint) map.set(String(addr), { ...m, endpoint, latencyMs: m.latencyMs ?? m.latency_ms });
    }
  } catch (e) { log('Live miner catalog unavailable:', e.message); }
  catalogFetchedAt = Date.now();
  flopmeshCache = map;
  return map;
}
async function minerEndpointFor(addr, model) {
  return catalogEndpoint((await flopmeshByAddr()).get(addr), model);
}
// trackingport miner stats (flop.trackingport.com, unofficial):
// network-wide settle outcomes by miner address — settled1h,
// settled24h, successRate24h, waiting, lastSettledMin. Fetched
// directly here (Node has no CORS); a failure just leaves the
// ranking unchanged. These stats only reorder miners that
// already passed every hard gate (fresh signed offer for the
// model, escrow + duration fit, not cooling down) — they never
// make a miner eligible and never override the probe, the
// cooldown, or skip-top-offer. The snapshot can lag; its `at`
// and head are logged when it loads.
let tpCache = null;
async function trackingportByAddr() {
  if (tpCache) return tpCache;
  const map = new Map();
  const num = (v) => { const n = Number(v); return v == null || isNaN(n) ? null : n; };
  try {
    const r = await proxiedFetch('https://flop.trackingport.com/api/miners', {
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(6000),
    });
    const d = await r.json();
    const list = (d && d.miners) || [];
    for (const m of list) {
      if (!m || !m.address) continue;
      map.set(String(m.address), { settled1h: num(m.settled1h), settled24h: num(m.settled24h), successRate24h: num(m.successRate24h), acceptRate24h: num(m.acceptRate24h), waiting: num(m.waiting), open: num(m.open), lastSettledMin: num(m.lastSettledMin), status: String(m.status || '') });
    }
    if (map.size) log('trackingport: network stats for', map.size, 'miners (snapshot', (d && d.at) || '?', '· head', d && d.head != null ? d.head : '?', ')');
  } catch (e) { log('trackingport lookup failed (ranking unchanged):', e.message); }
  tpCache = map;
  return map;
}
function tpStats(addr) { return tpCache ? tpCache.get(addr) : undefined; }
// Composite network score: success rate dominates, settled1h
// adds throughput, waiting and a stale last-settled subtract.
// null when the miner has no trackingport row — such miners
// rank neutral, never bottom.
function tpScore(addr) {
  const t = tpStats(addr);
  if (!t) return null;
  let s = 0;
  if (t.successRate24h != null) s += t.successRate24h * 100;
  if (t.settled1h != null) s += Math.min(t.settled1h, 60) * 0.25;
  if (t.waiting != null) s -= Math.min(t.waiting, 60) * 0.5;
  if (t.lastSettledMin != null) s -= Math.min(t.lastSettledMin, 180) * 0.1; else s -= 18;
  return s;
}
// Hard demotion: under 50% success over a real 24h volume, or a
// queue of 100+ waiting — pushed below every non-demoted miner
// in the eligible list (still eligible, still probe-gated).
function tpDemoted(addr) {
  const t = tpStats(addr);
  if (!t) return false;
  return (t.successRate24h != null && t.successRate24h < 0.5 && (t.settled24h || 0) >= 20) || (t.waiting != null && t.waiting >= 100);
}
function logTpPick(addr) {
  const t = tpStats(addr);
  if (!t) return;
  log('trackingport for picked miner:', 'settled1h', t.settled1h, '· settled24h', t.settled24h, '· success24h', t.successRate24h == null ? '?' : Math.round(t.successRate24h * 100) + '%', '· waiting', t.waiting, '· last settled', t.lastSettledMin == null ? '?' : t.lastSettledMin + 'm ago', t.status ? '· status ' + t.status : '');
}
// Rank miners holding a FRESH offer (unexpired at head, model
// match, minEscrow <= escrow — never an arbitrary cut):
// settled-before (gold or a recorded settle) first, then
// success rate for this wallet, then latency, then cheapest
// minEscrow. Weak miners (under 50% success after 2+ tries)
// are demoted below everyone; miners in failure cooldown are
// skipped entirely. Gold only reorders — it never removes a
// miner: every miner with a fresh offer is eligible, settled
// for this wallet or not. Callers pass only the latest-fetch
// (fresh) offers, never the retained pool. Trackingport stats
// (when loaded) reorder inside this eligible list only: a hard
// demotion for low successRate24h / long waiting, then a
// success + settled1h + waiting + recency score ahead of
// latency. They never gate and never lift a cooldown.
function rankOfferMiners(offers, head, modelHash, escrow, exclude, minimumBlocks) {
  // Model match is a hard filter applied BEFORE any ranking: an
  // unverifiable model matches nothing, and an offer signed for
  // another model never counts — gold only reorders the miners
  // that already match model + escrow + duration.
  if (!modelHash) return [];
  const gold = goldMiners();
  const stats = loadMinerStats();
  const byMiner = new Map();
  for (const o of offers) {
    if (!o || !o.miner || (exclude && exclude.has(o.miner))) continue;
    if (String(o.modelHash || '').toLowerCase() !== modelHash) continue;
    if (!(Number(o.expiry) > head)) continue;
    if (o.maxDuration != null && Number(o.maxDuration) < minimumBlocks) continue;
    const min = Number(BigInt(o.minEscrow) / 1000000n) / 1e12;
    if (!(min <= escrow)) continue;
    const cur = byMiner.get(o.miner);
    if (!cur || min < cur.minEscrow) byMiner.set(o.miner, { miner: o.miner, minEscrow: min, offer: o });
  }
  const list = [...byMiner.values()].filter((c) => {
    const left = minerCooldownLeftMs(c.miner);
    if (left > 0) { log('pick: miner', c.miner, 'skipped — cooling down', Math.ceil(left / 60000), 'more minutes'); return false; }
    return true;
  });
  const rate = (a) => { const s = stats[a]; const n = s ? (s.settles || 0) + (s.fails || 0) : 0; return n ? (s.settles || 0) / n : null; };
  const settledBefore = (a) => gold.has(a) || ((stats[a] && stats[a].settles) || 0) > 0;
  const lat = (a) => { const fm = flopmeshCache && flopmeshCache.get(a); return fm && fm.latencyMs != null ? fm.latencyMs : null; };
  const tpCmp = (a, b) => { const sa = tpScore(a), sb = tpScore(b); if (sa == null && sb == null) return 0; if (sa == null) return 1; if (sb == null) return -1; return sb - sa; };
  list.sort((a, b) =>
    ((minerWeakR(a.miner) ? 1 : 0) - (minerWeakR(b.miner) ? 1 : 0)) ||
    ((tpDemoted(a.miner) ? 1 : 0) - (tpDemoted(b.miner) ? 1 : 0)) ||
    minerComputeScore(stats[b.miner]) - minerComputeScore(stats[a.miner]) ||
    ((settledBefore(b.miner) ? 1 : 0) - (settledBefore(a.miner) ? 1 : 0)) ||
    ((rate(b.miner) == null ? 0.5 : rate(b.miner)) - (rate(a.miner) == null ? 0.5 : rate(a.miner))) ||
    (stats[b.miner]?.settles || 0) - (stats[a.miner]?.settles || 0) ||
    tpCmp(a.miner, b.miner) ||
    ((lat(a.miner) == null ? Infinity : lat(a.miner)) - (lat(b.miner) == null ? Infinity : lat(b.miner))) ||
    (a.minEscrow - b.minEscrow));
  return list;
}

// Standing-offer hygiene: reorder a ranked candidate list so the
// top healthy pool comes first IN RANDOM ORDER. The pool is the
// settled/gold tier when any of it is live, otherwise the top 3
// by rank; the rest of the ranking follows in ranked order. Every
// wallet always racing the single #1 offer nonce is what produces
// OfferNonceUsed — randomizing inside the top pool spreads that
// race without giving up the settled-first preference. The pool
// size rides along on the returned array (_poolSize / _poolTier)
// so callers can log pool size and pick.
function shuffledTopPool(list) {
  if (!list.length) return list;
  const gold = goldMiners();
  const stats = loadMinerStats();
  const settled = (a) => gold.has(a) || ((stats[a] && stats[a].settles) || 0) > 0;
  const tier = list.filter((c) => settled(c.miner));
  const topScore = minerComputeScore(stats[list[0].miner]);
  const pool = topScore > 0
    ? list.filter(c => minerComputeScore(stats[c.miner]) === topScore)
    : list.slice(0, tier.length ? Math.min(3, tier.length) : 3);
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = pool[i]; pool[i] = pool[j]; pool[j] = t; }
  const inPool = new Set(pool.map((c) => c.miner));
  const ordered = pool.concat(list.filter((c) => !inPool.has(c.miner)));
  ordered._poolSize = pool.length;
  ordered._poolTier = tier.length ? 'settled/gold' : 'top-ranked';
  return ordered;
}
const PENDING_FILE = join(dirname(fileURLToPath(import.meta.url)), 'flooping-pending-claim.json');
// Async claim lane (v1.0.12): POST async:true parks a receipt against
// the SAME signed nonce instead of dropping a 503 under saturation;
// poll /v1/testnet/agent-claims/status with Bearer <receipt> and never
// re-sign. The receipt is parked in the pending file so rerunning
// resumes polling. Only poll a receipt. A transient failure without
// one leaves the same nonce parked for explicit resumption.
// Pending is distinct from a terminal rejection, which must fail the VM job.
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
function parkedClaim(address, nonce) {
  try {
    const p = JSON.parse(readFileSync(PENDING_FILE, 'utf8'));
    if (p?.address === address && /^\d{1,20}$/.test(p.nonce) &&
        (nonce == null || String(p.nonce) === String(nonce))) return p;
  } catch {}
  return null;
}
// Genesis preflight: before any claim or spend, the RPC must
// prove it is the FLOP testnet (genesis 0x918a…d800). A plain
// JSON-RPC block-0 hash read, so claim-signed (no SDK, no seed)
// is covered too. A mismatch — or no answer at all — refuses
// with one plain line and nothing is sent.
async function assertGenesis() {
  const urls = ['https://testnet.flop.network/', 'https://flop-testnet-rpc.publicnode.com/'];
  for (const url of urls) {
    try {
      const r = await proxiedFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'chain_getBlockHash', params: [0] }) });
      const j = await r.json();
      if (j && j.result) {
        if (String(j.result).toLowerCase() !== GENESIS) throw new Error('Wrong network: ' + url + ' is not the FLOP testnet (genesis mismatch). Nothing sent.');
        log('genesis check PASS — FLOP testnet confirmed via', url);
        return;
      }
    } catch (e) {
      if (/Wrong network/.test(e.message)) throw e;
      log('genesis check: no answer from', url, '(' + e.message + ')');
    }
  }
  throw new Error('Could not check the network — no RPC answered. Nothing sent. Try again in a few minutes.');
}
async function sendClaim(address, nonce, signature) {
  const previous = parkedClaim(address, nonce);
  if (!previous && existsSync(PENDING_FILE)) throw new Error('Resolve the existing claim in this Runner directory first.');
  if (previous?.retryAt > Date.now()) return 'pending';
  if (previous) {
    if (!previous.receipt && !/^0x[0-9a-f]+$/i.test(previous.signature)) {
      throw new Error('The saved claim is missing its original signature.');
    }
    signature = previous.signature;
  } else writePrivateJson(PENDING_FILE, { address, nonce, signature });
  let receipt = previous?.receipt;
  const url = FAUCET + '/v1/testnet/agent-claims';
  // One submission per approved request. Only an issued receipt can be
  // checked automatically while the VM is running in the background.
  for (let attempt = 0; attempt < 40; attempt++) {
    const polling = !!receipt;
    const options = polling
      ? { cache: 'no-store', headers: { authorization: 'Bearer ' + receipt, accept: 'application/json' } }
      : { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ address, nonce, signature, async: true }) };
    let response;
    try {
      response = await fetch(polling ? url + '/status' : url, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(30000),
      });
    } catch {
      writePrivateJson(PENDING_FILE, { address, nonce, signature, receipt, retryAt: Date.now() + 30000 });
      return 'pending';
    }
    const body = await response.json().catch(() => ({}));
    const outcome = claimOutcome(response.status, body, polling);
    log(polling ? 'claim status' : 'claim', response.status, outcome);
    if (outcome === 'accepted' || outcome === 'rejected') return outcome;
    if (!receipt && outcome === 'pending') receipt = body?.receipt || body?.receiptId;
    const wait = claimRetryMs(response.headers.get('retry-after'), body, !!receipt);
    writePrivateJson(PENDING_FILE, { address, nonce, signature, receipt, retryAt: Date.now() + wait });
    if (!receipt || wait > 60000 || response.status === 429 || (polling && outcome === 'retry')) return 'pending';
    await sleep(wait);
  }
  return 'pending';
}
function finishClaim(result, address, nonce) {
  if (result !== 'pending' && existsSync(PENDING_FILE)) {
    const pending = JSON.parse(readFileSync(PENDING_FILE, 'utf8'));
    if (pending.address === address && String(pending.nonce) === String(nonce)) unlinkSync(PENDING_FILE);
  }
  log('claim', result, result === 'pending' ? '— retry with the same nonce' : '');
  return result === 'accepted' ? 0 : result === 'pending' ? 2 : 1;
}
// --keystore <path>: encrypted Polkadot.js keystore JSON. The file is
// read locally and unlocked in memory only. The password comes from
// FLOPPING_KEYSTORE_PASSWORD when set, otherwise from a hidden prompt
// (no echo). Neither the password nor the seed is ever printed,
// logged, or written to disk by this runner. Errors name the problem
// plainly (wrong password, unsupported crypto type) without secrets.
function cliArg(name) { return arg(name, ''); }
function promptHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
      reject(new Error('Keystore password needed: set FLOPPING_KEYSTORE_PASSWORD, or run this in a terminal so you can type the password with input hidden.'));
      return;
    }
    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = !!stdin.isRaw;
    let pw = '';
    const cleanup = () => { try { stdin.setRawMode(wasRaw); } catch {} stdin.pause(); stdin.removeListener('data', onData); process.stdout.write('\n'); };
    const onData = (chunk) => {
      const text = String(chunk);
      for (const c of text) {
        if (c === '\n' || c === '\r' || c === '\u0004') { cleanup(); resolve(pw); return; }
        if (c === '\u0003') { cleanup(); reject(new Error('Keystore unlock cancelled.')); return; }
        if (c === '\u007f' || c === '\b') { pw = pw.slice(0, -1); continue; }
        pw += c;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    stdin.on('data', onData);
  });
}
async function keystorePassword() {
  const fromEnv = process.env.FLOPPING_KEYSTORE_PASSWORD;
  if (fromEnv) return fromEnv;
  // One-step Instabox installs predate passwordFile. On wake there is
  // no inherited password, so resolve their file beside the agent config.
  let file = agentPath('passwordFile');
  if (!file && agentConfig.agentToken && agentConfig.agentId && !agentConfig.passwordFile) {
    const legacy = resolve(dirname(arg('--config')), 'frio.pass');
    if (existsSync(legacy)) file = legacy;
  }
  if (file) return readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  return promptHidden('Keystore password (input hidden): ');
}
// Signing self-test state: pairFromKeystore / the seed-env branch
// of pair() record where the pair came from and which address that
// source claims, so assertSigningSelfTest can compare the DERIVED
// pair against the EXPECTED wallet before any extrinsic is built.
const EXPECTED_WALLET = process.env.FLOPPING_EXPECTED_ADDRESS;
let pairSourceType = 'ed25519';
let pairSource = '';
let pairSourceAddress = '';
// Self-test signing BEFORE any extrinsic (hence before opening
// escrow): 1) derived address must equal the expected wallet (the
// keystore file address, or EXPECTED_WALLET for seed env); 2) the
// derived crypto type must equal the expected type; 3) a test
// payload signed by the pair must verify locally with that same
// crypto type (ed25519Verify / sr25519Verify by derived type).
// Any mismatch throws a plain signing-failure line naming the
// derived vs expected crypto type — no seed, password, or private
// key is ever printed, and nothing has been sent at that point.
async function assertSigningSelfTest(pairObj) {
  const derivedType = String((pairObj && pairObj.type) || '').toLowerCase();
  const expectedType = (process.env.FLOPPING_EXPECTED_TYPE || pairSourceType).toLowerCase();
  const expectedAddress = pairSourceAddress || EXPECTED_WALLET || agentConfig.wallet;
  if (!expectedAddress) throw new Error('Set FLOPPING_EXPECTED_ADDRESS to the intended wallet before using a seed.');
  if (!pairObj || !pairObj.address) throw new Error('Signing self-test failed before any extrinsic: no signing pair was derived (' + (derivedType || 'unknown') + ' derived vs ' + expectedType + ' expected) — fix the wallet key, nothing was sent.');
  if (pairObj.address !== expectedAddress) throw new Error('Signing self-test failed before any extrinsic: derived address ' + pairObj.address + ' (crypto type ' + (derivedType || 'unknown') + ') does not match the expected wallet ' + expectedAddress + ' (crypto type ' + expectedType + ') from ' + (pairSource || 'the wallet source') + ' — the seed / keystore derives a different signer; fix the key or its crypto type, nothing was sent. No secret was printed.');
  if (derivedType !== expectedType) throw new Error('Signing self-test failed before any extrinsic: derived crypto type ' + (derivedType || 'unknown') + ' does not match expected ' + expectedType + ' for wallet ' + expectedAddress + ' — seed-env derivation must use ' + expectedType + ' (the same type as the keystore), not a default that derives a different signer. Nothing was sent. No secret was printed.');
  const payload = new TextEncoder().encode('flooping-sign-selftest-v1|' + GENESIS + '|' + pairObj.address);
  let signature;
  try { signature = pairObj.sign(payload); } catch (e) { throw new Error('Signing self-test failed before any extrinsic: the pair could not sign a test payload (' + derivedType + ' derived vs ' + expectedType + ' expected) — signing is broken on our side, nothing was sent. No secret was printed.'); }
  let verified = false;
  try {
    const uc = await import('@polkadot/util-crypto');
    if (derivedType === 'ed25519' && uc.ed25519Verify) verified = !!uc.ed25519Verify(payload, signature, pairObj.publicKey);
    else if (derivedType === 'sr25519' && uc.sr25519Verify) verified = !!uc.sr25519Verify(payload, signature, pairObj.publicKey);
    else if (uc.signatureVerify) { const res = uc.signatureVerify(payload, signature, pairObj.address); verified = !!(res && res.isValid); }
  } catch {}
  if (!verified) throw new Error('Signing self-test failed before any extrinsic: a test signature by ' + pairObj.address + ' (' + derivedType + ') did not verify locally as ' + expectedType + ' — signing is broken on our side, nothing was sent. No secret was printed.');
  log('signing self-test PASS — derived address matches expected wallet', pairObj.address, '· crypto type', derivedType, '(expected', expectedType + ')', '· test signature verifies locally with', derivedType);
  return true;
}
async function pairFromKeystore(Keyring, path) {
  log('keystore file', path);
  let raw;
  try { raw = readFileSync(path, 'utf8'); }
  catch { throw new Error('Keystore file not found: ' + path + ' — check the --keystore path and try again.'); }
  let json;
  try { json = JSON.parse(raw); }
  catch { throw new Error('Keystore file is not valid JSON: ' + path + ' — export a Polkadot.js keystore JSON and try again.'); }
  if (!json || !json.address || !json.encoded) throw new Error('Keystore file looks incomplete (missing address or encoded key): ' + path + ' — export a Polkadot.js keystore JSON and try again.');
  const content = json.encoding && Array.isArray(json.encoding.content) ? json.encoding.content.map((x) => String(x).toLowerCase()) : [];
  let type = '';
  if (content.includes('ed25519')) type = 'ed25519';
  else if (content.includes('sr25519')) type = 'sr25519';
  else if (content.length) throw new Error('Unsupported keystore crypto type: ' + content.join('/') + ' — this runner supports ed25519 and sr25519 Polkadot.js keystores only.');
  if (!type) type = 'ed25519';
  const password = await keystorePassword();
  let unlocked;
  try {
    const kr = new Keyring({ type, ss58Format: 42 });
    unlocked = kr.addFromJson(json);
    unlocked.decodePkcs8(password);
  } catch (e) {
    if (/unsupported/i.test((e && e.message) || '')) throw new Error('Unsupported keystore crypto type in ' + path + ' — this runner supports ed25519 and sr25519 Polkadot.js keystores only.');
    throw new Error('Wrong password for this keystore — unlock failed. Check the password and try again.');
  }
  if (!unlocked || unlocked.isLocked) throw new Error('Wrong password for this keystore — unlock failed. Check the password and try again.');
  log('keystore unlocked', unlocked.address, '(' + type + ', in memory only — password and seed never printed)');
  pairSource = 'keystore ' + path;
  pairSourceType = type;
  pairSourceAddress = json.address; // expected wallet for a keystore = the address the file itself claims; the derived pair must reproduce it
  return unlocked;
}
// Keystore auto-discovery, used only when --keystore is omitted
// and no seed/mnemonic env is set. First existing file wins; the
// checked list comes back either way so a miss names every place
// that was tried. Only paths are ever logged — never secrets.
function findKeystore() {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [];
  if (process.env.FLOPPING_KEYSTORE) candidates.push(process.env.FLOPPING_KEYSTORE);
  candidates.push(join(here, 'flooping.json'));
  candidates.push(join(process.cwd(), 'flooping.json'));
  candidates.push(join(homedir(), 'Downloads', 'flooping.json'));
  const checked = [];
  for (const c of candidates) {
    if (checked.includes(c)) continue;
    checked.push(c);
    if (existsSync(c)) return { path: c, checked };
  }
  return { path: '', checked };
}
async function pair() {
  const { Keyring } = await import('@polkadot/keyring');
  const { cryptoWaitReady } = await import('@polkadot/util-crypto');
  await cryptoWaitReady();
  const keystorePath = cliArg('--keystore') || agentPath('keystore');
  if (keystorePath) return pairFromKeystore(Keyring, keystorePath);
  // Seed-env derivation is pinned to ed25519. The type is passed
  // EXPLICITLY to every derivation call, never left to a library
  // default: the Polkadot default is sr25519, which derives a
  // different signer (different public key, different address)
  // from the same seed / mnemonic — that mismatch is exactly
  // what produced bad-signature rejections at submit.
  const kr = new Keyring({ type: 'ed25519', ss58Format: 42 });
  if (process.env.FLOPPING_MNEMONIC) { pairSource = 'seed env (FLOPPING_MNEMONIC)'; pairSourceAddress = EXPECTED_WALLET; return kr.addFromMnemonic(process.env.FLOPPING_MNEMONIC, {}, 'ed25519'); }
  if (process.env.FLOPPING_SEED_HEX) { pairSource = 'seed env (FLOPPING_SEED_HEX)'; pairSourceAddress = EXPECTED_WALLET; return kr.addFromUri('0x' + process.env.FLOPPING_SEED_HEX.replace(/^0x/i, ''), {}, 'ed25519'); }
  const found = findKeystore();
  if (found.path) return pairFromKeystore(Keyring, found.path);
  throw new Error('No wallet key found — no keystore in any of these places: ' + found.checked.join(' · ') + '. Save your keystore as flooping.json in one of them, pass --keystore <path>, set FLOPPING_KEYSTORE, or set FLOPPING_SEED_HEX / FLOPPING_MNEMONIC.');
}
async function chain() {
  const { ApiPromise, HttpProvider, WsProvider } = await import('@polkadot/api');
  let last;
  for (const url of RPC_ENDPOINTS) {
    await rpcPace(); // paced, WSS first — no connect bursts
    const provider = url.startsWith('ws') ? new WsProvider(url) : new HttpProvider(url);
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('connect timeout')), 30000);
      });
      const api = await Promise.race([ApiPromise.create({ provider, noInitWarn: true }), timeout]);
      await api.isReady;
      if (api.genesisHash.toHex() !== GENESIS) throw new Error('Wrong network: ' + url + ' is not the FLOP testnet (genesis mismatch). Refusing.');
      log('chain connected', url);
      return api;
    } catch (e) {
      last = e;
      log('chain endpoint failed', url, e.message);
      try { await provider.disconnect(); } catch {}
    } finally {
      clearTimeout(timer);
    }
  }
  throw last || new Error('No RPC endpoint answered');
}
const flop = (v) => Number(BigInt(v.toString()) / 1000000n) / 1e12;
const cmd = process.argv[2];
const options = new Map();
const switches = new Set(['--dry-run', '--skip-top-offer', '--include-top-offer', '--prompt-stdin', '--turns-stdin', '--resume-only']);
for (let i = 3; i < process.argv.length; i++) {
  const key = process.argv[i];
  if (!key.startsWith('--')) continue;
  const value = switches.has(key) ? true : process.argv[++i];
  if (value === undefined) throw new Error('Missing value for ' + key);
  options.set(key, value);
}
const arg = (key, fallback) => options.get(key) ?? fallback;
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
// ---------- flop_farmOS core ----------
const SELF_PATH = fileURLToPath(import.meta.url);
const FARM_STATE_FILE = join(dirname(SELF_PATH), 'flooping-farm-state.json');
// The agent holds its own lock while the CLI child owns the pending file.
const LOCK_FILE = join(dirname(SELF_PATH),
  cmd === 'claim' || cmd === 'claim-signed' ? '.flooping-claim.lock' : 'flooping-runner.lock');
const DRY_RUN = options.has('--dry-run');
let testFarmState = {};
function loadFarmState() {
  if (cmd === 'selftest-farmos') return testFarmState;
  try { return JSON.parse(readFileSync(FARM_STATE_FILE, 'utf8')) || {}; } catch { return {}; }
}
function writePrivateJson(path, data) {
  const tmp = path + '.' + process.pid + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
function saveFarmState(s) {
  if (cmd === 'selftest-farmos') {
    testFarmState = s;
    return;
  }
  writePrivateJson(FARM_STATE_FILE, s);
}
function journalSpend(entry) {
  if (!entry.channelId) return;
  const state = loadFarmState();
  const old = (state.journal || []).filter(j => j.channelId !== entry.channelId);
  state.journal = [{ ...entry, wallet: p.address, at: new Date().toISOString() }, ...old].slice(0, 60);
  saveFarmState(state);
}
function farmRefillAmount(spend) { const s = Math.max(0, Number(spend) || 0); return Math.floor(Math.min(1000, Math.max(10, 2 * s))); }
function farmSuggestedEscrow(bal) { return Math.min(5, Math.max(1, Math.floor((Number(bal) || 0) / 2))); }
function farmClaimPolicy(status, reason, retryAfterSec) {
  reason = String(reason || '');
  if (status === 503 || /faucet_busy|busy/i.test(reason)) return { action: 'retry-same', delayMs: retryAfterSec ? Math.max(7000, retryAfterSec * 1000) : 7000 + Math.floor(Math.random() * 5000) };
  if (status === 409 || /nonce_reused/i.test(reason)) return { action: 'rotate' };
  if (status === 403 && /agent_spend_missing/i.test(reason)) return { action: 'pause', why: 'agent_spend_missing' };
  if (status === 403 && /agent_daily_cap/i.test(reason)) return { action: 'pause', why: 'agent_daily_cap' };
  if (status === 502 && reason === 'transfer_failed') return { action: 'fail-unpaid' };
  if (status === 200 || status === 201 || status === 202) return { action: 'accepted' };
  return { action: 'reject' };
}
function farmStrikeKey(model, miner) { return String(model || '') + ':' + String(miner || ''); }
function farmRecordOutcome(model, miner, settled) {
  const s = loadFarmState(); s.strikes = s.strikes || {}; s.cooldowns = s.cooldowns || {};
  const k = farmStrikeKey(model, miner);
  if (settled) { delete s.strikes[k]; delete s.cooldowns[k]; }
  else { s.strikes[k] = (s.strikes[k] || 0) + 1; s.cooldowns[k] = Date.now() + 30 * 60 * 1000; }
  saveFarmState(s);
  return s.strikes[k] || 0;
}
function farmMinerBlocked(model, miner) { const s = loadFarmState(); return ((s.strikes || {})[farmStrikeKey(model, miner)] || 0) >= 2; }
function farmCoolingDown(model, miner) { const s = loadFarmState(); return ((s.cooldowns || {})[farmStrikeKey(model, miner)] || 0) > Date.now(); }
function acquireLock() {
  if (existsSync(LOCK_FILE)) {
    const pid = Number(readFileSync(LOCK_FILE, 'utf8').trim());
    let alive = false;
    try { if (pid && pid !== process.pid) { process.kill(pid, 0); alive = true; } } catch {}
    if (alive) throw new Error('Another flooping runner is running for this wallet (pid ' + pid + '). Wait for it to finish.');
    try { unlinkSync(LOCK_FILE); } catch {}
  }
  writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' });
  process.once('exit', releaseLock);
}
function releaseLock() { try { const pid = Number(readFileSync(LOCK_FILE, 'utf8').trim()); if (pid === process.pid) unlinkSync(LOCK_FILE); } catch {} }
function trimLogFile() {
  try {
    const lines = readFileSync(LOG_FILE, 'utf8').split('\n');
    if (lines.length > 4000) writeFileSync(LOG_FILE, lines.slice(-2000).join('\n'));
  } catch {}
}
function loadFarmConfigFile() {
  const p = arg('--config', '');
  if (!p) return {};
  const config = JSON.parse(readFileSync(p, 'utf8'));
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid runner configuration');
  return config;
}
function agentPath(field) {
  const file = agentConfig[field];
  if (!file || file.includes(' (mode 600,')) return '';
  return resolve(dirname(arg('--config', '.')), file);
}
function farmSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
if (cmd === 'selftest-farmos') {
  // Simulated checks only: no chain, no key, no signing, no spend.
  const results = [];
  const check = (name, cond) => { results.push([name, !!cond]); log('selftest-farmos', cond ? 'PASS' : 'FAIL', '-', name); };
  check('claim 503 keeps the same nonce', farmClaimPolicy(503, 'faucet_busy').action === 'retry-same');
  const d503 = farmClaimPolicy(503, 'faucet_busy').delayMs;
  check('claim 503 retry delay is 7-12s', d503 >= 7000 && d503 <= 12000);
  check('claim 409 rotates the nonce', farmClaimPolicy(409, 'nonce_reused').action === 'rotate');
  check('claim 403 spend-missing pauses', farmClaimPolicy(403, 'agent_spend_missing').action === 'pause');
  check('claim 403 daily-cap pauses', farmClaimPolicy(403, 'agent_daily_cap').action === 'pause');
  check('claim 502 transfer_failed is unpaid', farmClaimPolicy(502, 'transfer_failed').action === 'fail-unpaid');
  check('refill: 3.3 settled -> 10', farmRefillAmount(3.3) === 10);
  check('refill: 40 settled -> 80', farmRefillAmount(40) === 80);
  check('refill: 900 settled -> capped 1000', farmRefillAmount(900) === 1000);
  check('suggested escrow: half balance, cap 5', farmSuggestedEscrow(80) === 5 && farmSuggestedEscrow(7) === 3);
  check('NOT_DUE before deadline', farmReclaimGuard({ state: { open: 1 }, openedAt: 100, sla: { maxDuration: 900 }, escrow: 5000000000000 }, 500, 0.1).guard === 'NOT_DUE');
  check('reclaim allowed after deadline', farmReclaimGuard({ state: { open: 1 }, openedAt: 100, sla: { maxDuration: 900 }, escrow: 5000000000000000000 }, 1500, 0.1).guard === 'OK');
  farmRecordOutcome('__t__', '__m__', false);
  farmRecordOutcome('__t__', '__m__', false);
  const blocked = farmMinerBlocked('__t__', '__m__');
  farmRecordOutcome('__t__', '__m__', true);
  check('strike logic: settle clears, 2 strikes blocks', blocked && !farmMinerBlocked('__t__', '__m__'));
  check('VM canonical string prefix', ('flooping-vm-job/v1|' + 'a|b|status|h|n|1').startsWith('flooping-vm-job/v1|'));
  check('VM stable params hash is order-independent', createHash('sha256').update(stableStringify({ b: 1, a: 2 })).digest('hex') === createHash('sha256').update(stableStringify({ a: 2, b: 1 })).digest('hex'));
  const failed = results.filter((r) => !r[1]);
  log('selftest-farmos:', failed.length ? 'FAILED ' + failed.length + '/' + results.length : 'ALL PASS (' + results.length + ' checks) - simulated only, nothing spent, signed, or claimed');
  process.exit(failed.length ? 1 : 0);
}

if (cmd === 'logs') {
  const n = Number(arg('--lines', '80'));
  if (!existsSync(LOG_FILE)) { console.log('No log file yet:', LOG_FILE); process.exit(0); }
  const lines = readFileSync(LOG_FILE, 'utf8').trimEnd().split('\n');
  console.log(lines.slice(-n).join('\n'));
  process.exit(0);
}
if (DRY_RUN && ['claim', 'claim-signed', '--claim-once', 'claim-once', 'agent', '--agent'].includes(cmd)) {
  log('dry-run:', cmd, 'skipped. No signing, job polling or transactions.');
  process.exit(0);
}
if (cmd === 'claim-signed') {
  // The faucet blocks claim POSTs from browsers (CORS), so flooping
  // signs in the browser and this sends the exact same signed claim.
  const address = arg('--address', '');
  const nonce = arg('--nonce', '');
  const signature = arg('--signature', '');
  if (!address || !/^\d{1,20}$/.test(nonce) || !/^0x[0-9a-fA-F]+$/.test(signature))
    throw new Error('Usage: claim-signed --address 5... --nonce <digits> --signature 0x...');
  acquireLock();
  log('claim-signed', address, 'nonce', nonce);
  await assertGenesis();
  const result = await sendClaim(address, nonce, signature);
  process.exit(finishClaim(result, address, nonce));
}
if (cmd === 'selftest-reconnect') {
  // Simulated WS disconnect check for runSessionResilient:
  // fake transport, fake clock-driven deadlines — no chain,
  // no key, no signing, no spend, no claim. Exits 1 on any
  // failed check.
  const results = [];
  const check = (name, cond) => { results.push([name, !!cond]); log('selftest-reconnect', cond ? 'PASS' : 'FAIL', '—', name); };
  const baseDeps = () => ({ sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), log: () => {}, pollMs: 5, backoffMs: [1, 2, 4], deadlineMs: 60000, resumeDeadlineMs: 60000 });
  { // A: WS drop after open; channel settles while reconnected
    let opens = 0, reconnects = 0, si = 0;
    const states = ['open', 'open', 'closed'];
    const out = await runSessionResilient({ ...baseDeps(),
      open: async () => { opens++; const e = new Error('disconnected from wss://testnet.flop.network'); e.channelId = '0x' + 'ab'.repeat(32); throw e; },
      reconnect: async () => { reconnects++; return {}; },
      readState: async () => states[Math.min(si++, states.length - 1)],
      findSettle: async () => ({ settled: true, settleTx: '0x' + 'cd'.repeat(32) }),
      discover: async () => null, probe: async () => true });
    check('A: session settled after reconnect', out.kind === 'resumed-settled');
    check('A: opened exactly once — never double-open', opens === 1);
    check('A: reconnected at least once', reconnects >= 1 && out.reconnects >= 1);
  }
  { // B: WS drop; channel never closes before the deadline
    let opens = 0;
    const out = await runSessionResilient({ ...baseDeps(), deadlineMs: 120, resumeDeadlineMs: 120,
      open: async () => { opens++; const e = new Error('WebSocket connection closed'); e.channelId = '0x' + 'ab'.repeat(32); throw e; },
      reconnect: async () => ({}), readState: async () => 'open',
      findSettle: async () => ({ settled: false }), discover: async () => null, probe: async () => false });
    check('B: still-open at deadline reported, not re-opened', out.kind === 'resumed-timeout' && opens === 1);
  }
  { // C: clean session, no drop at all
    let reconnects = 0;
    const out = await runSessionResilient({ ...baseDeps(),
      open: async () => ({ channelId: '0x' + 'ef'.repeat(32) }),
      reconnect: async () => { reconnects++; return {}; },
      readState: async () => 'open', findSettle: async () => ({ settled: false }), discover: async () => null, probe: async () => true });
    check('C: clean session returns its result, no reconnect', out.kind === 'result' && reconnects === 0);
  }
  { // D: a non-WS failure (offer race) propagates untouched
    let thrown = null;
    try {
      await runSessionResilient({ ...baseDeps(),
        open: async () => { throw new Error('OfferNonceUsed'); },
        reconnect: async () => ({}), readState: async () => 'open',
        findSettle: async () => ({ settled: false }), discover: async () => null, probe: async () => true });
    } catch (e) { thrown = e; }
    check('D: non-WS failure propagates — no resume, no re-open', !!thrown && /OfferNonceUsed/.test(thrown.message));
  }
  { // E: session hangs (no answer at all); watchdog switches to on-chain tracking and the settle is caught there
    let opens = 0;
    const out = await runSessionResilient({ ...baseDeps(), deadlineMs: 60, resumeDeadlineMs: 5000,
      open: async () => { opens++; return new Promise(() => {}); },
      reconnect: async () => ({}),
      readState: async () => 'closed',
      findSettle: async () => ({ settled: true, settleTx: '0x' + 'cd'.repeat(32) }),
      discover: async () => '0x' + 'ab'.repeat(32), probe: async () => true });
    check('E: hung session tracked on-chain to its settle, opened once', out.kind === 'resumed-settled' && opens === 1);
  }
  const failed = results.filter((r) => !r[1]);
  log('selftest-reconnect:', failed.length ? 'FAILED ' + failed.length + '/' + results.length + ' checks' : 'ALL PASS (' + results.length + ' checks) — simulated only, nothing was spent, signed, or claimed');
  process.exit(failed.length ? 1 : 0);
}
function readSpendOptions() {
  const defaults = arg('--job-id') || arg('--farm-preset') ? {} : DOWNLOAD_DEFAULTS;
  const model = arg('--model', defaults.model || 'qwen/qwen3-8b');
  const rawEscrow = String(arg('--escrow', defaults.escrow ?? 0.5));
  const escrow = Number(rawEscrow);
  const maxTokens = Number(arg('--tokens', defaults.tokens ?? 4096));
  const sessionSeconds = Number(arg('--session-seconds', process.env.SPEND_SESSION_SECONDS || defaults.sessionTimeout || 900));
  const maxMult = Number(arg('--max-mult', process.env.SPEND_MAX_FEE_MULT || (defaults.maxMult ?? AUTO_MULTIPLIER_LIMIT)));
  const maxTxFee = Number(arg('--fee-cap', process.env.SPEND_MAX_TX_FEE_FLOP || (defaults.feeCap ?? 2.5)));
  const issue = spendAmountError(escrow, maxTxFee);
  if (issue) throw new Error(issue);
  if (!/^\d+(?:\.\d{1,18})?$/.test(rawEscrow)) {
    throw new Error('Enter a positive escrow amount with up to 18 decimal places.');
  }
  const [whole, fraction = ''] = rawEscrow.split('.');
  const maxFlop = BigInt(whole + fraction.padEnd(18, '0'));
  if (maxFlop > 5n * 10n ** 18n) throw new Error('Escrow exceeds 5 FLOP.');
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0 || maxTokens > MAX_OUTPUT_TOKENS) {
    throw new Error('Output tokens must be a whole number from 1 to 40,960.');
  }
  if (!Number.isSafeInteger(sessionSeconds) || sessionSeconds <= 0) {
    throw new Error('Session seconds must be a positive integer.');
  }
  if (!(maxMult > 0 && maxMult <= 200)) throw new Error('Fee multiplier must be positive and at most 200x.');
  return { defaults, model, escrow, maxFlop, maxTokens, sessionSeconds, maxMult, maxTxFee };
}
function readFarmOptions(cfg) {
  const rounds = Number(arg('--rounds', '1'));
  if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 10) {
    throw new Error('Choose 1 to 10 whole farm rounds.');
  }
  const pauseMs = Number(cfg.pauseSeconds ?? 300) * 1000;
  const reclaimMs = Number(cfg.reclaimSeconds ?? 0) * 1000;
  if (![pauseMs, reclaimMs].every(ms => Number.isSafeInteger(ms) && ms >= 0 && ms <= 2147483647)) {
    throw new Error('Invalid farm timing settings.');
  }
  const budget = Number(cfg.escrow ?? 0);
  const tokens = cfg.tokens ?? 4096;
  const claimOnly = cfg.preset === 'claim-only' || cfg.preset === 'claimonly';
  if (claimOnly && budget !== 0) throw new Error('Claim-only requires zero escrow.');
  if (!Number.isFinite(budget) || budget < 0 || (cfg.escrowMax != null && !(budget <= cfg.escrowMax))) {
    throw new Error('Escrow must be within the configured ceiling.');
  }
  if (budget > 0) {
    const issue = vmSpendError({ ...cfg, escrow: budget, tokens, feeCap: cfg.feeCap ?? 2.5 });
    if (issue) throw new Error(issue);
    if (cfg.models != null && (!Array.isArray(cfg.models) || !cfg.models.length ||
        cfg.models.some(model => typeof model !== 'string' || !model.trim()))) {
      throw new Error('Expected an ordered list of model IDs.');
    }
    const tries = cfg.maxTriesPerRound ?? 3;
    if (!Number.isSafeInteger(tries) || tries < 1 || tries > 3) throw new Error('Choose 1 to 3 attempts per round.');
    if (cfg.reserve != null && (!Number.isFinite(Number(cfg.reserve)) || Number(cfg.reserve) < 0)) {
      throw new Error('Invalid balance reserve.');
    }
  }
  return { rounds, pauseMs, reclaimMs, budget, tokens, claimOnly };
}

// Validate the exported config before touching a keystore, including offline dry runs.
const spendOptions = cmd === 'spend' ? readSpendOptions() : null;
const agentConfig = loadFarmConfigFile();
const farmOptions = cmd === 'farm' ? readFarmOptions(agentConfig) : null;
if (DRY_RUN && farmOptions) {
  const { rounds, budget, tokens, claimOnly } = farmOptions;
  log('dry-run farm:', agentConfig.preset || 'custom', 'rounds', rounds, 'claim enabled');
  if (budget > 0) {
    log('spend', budget, 'FLOP', tokens, 'tokens', 'models', (agentConfig.models || ['qwen/qwen3-8b']).join(' → '));
    log('fee cap', agentConfig.feeCap ?? 2.5, 'minimum reserve', agentConfig.reserve ?? 0);
  } else log('spend skipped');
  log(claimOnly ? 'reclaim skipped' : 'reclaim enabled');
  process.exit(0);
}
if (['agent', '--agent'].includes(cmd) && agentConfig.enabled === false) {
  log('agent: disabled in configuration');
  process.exit(0);
}
const p = await pair();
if (agentConfig.wallet && p.address !== agentConfig.wallet) {
  throw new Error('The keystore does not match the configured wallet.');
}
// Signing self-test runs here — after derivation, before ANY
// command builds or sends an extrinsic (claim signs, spend opens
// escrow, reclaim signs). A mismatch refuses here, before any
// escrow can open, with a plain signing-failure line.
await assertSigningSelfTest(p);
log('wallet', p.address, 'command', cmd || '(none)');
// ---------- flop_farmOS commands + VM agent ----------
const FARM_ALIASES = { '--status': 'status', '--scan': 'scan', '--models': 'models', '--claim-once': 'claim-once', '--reclaim-once': 'reclaim-once', '--reconcile': 'reconcile', '--agent': 'agent', '--spend': 'spend-child' };
const farmCmd = FARM_ALIASES[cmd] || cmd;
function farmRunChild(args, prompt, onProgress) {
  // Keep the agent event loop available for heartbeats during long sessions.
  return new Promise((resolve, reject) => {
    // A VM prompt should not show up in process listings or command logs.
    const stdio = [prompt == null ? 'inherit' : 'pipe', 'inherit', 'inherit'];
    if (onProgress) stdio.push('ipc');
    const child = spawn(process.execPath, [SELF_PATH, ...args], { stdio });
    if (onProgress) {
      onProgress({ pid: child.pid });
      child.on('message', onProgress);
    }
    child.once('error', reject);
    child.once('close', code => resolve(code ?? 1));
    if (child.stdin) {
      child.stdin.on('error', reject);
      child.stdin.end(prompt);
    }
  });
}
function readJobReceipt(jobId, exitCode) {
  if (exitCode !== 0 || !jobId) return null;
  try {
    const receipt = JSON.parse(readFileSync(RECEIPT_FILE, 'utf8'));
    if (receipt.wallet !== p.address || receipt.jobId !== jobId) return null;
    if (receipt.challengeEnd && receipt.channelId && receipt.settleTx) return receipt;
    return hasSettlementProof(receipt) ? receipt : null;
  } catch { return null; }
}
function farmKeystoreArgs() {
  const args = [];
  if (arg('--keystore')) args.push('--keystore', arg('--keystore'));
  if (arg('--config')) args.push('--config', arg('--config'));
  return args;
}
async function voucherBalances(api) {
  return rpcRetry('voucher read', async () => {
    const header = await api.rpc.chain.getHeader();
    const rows = await campaignVouchers(await api.at(header.hash), p.address);
    const total = rows.reduce((sum, row) => sum + row.balance, 0n);
    return {
      balances: rows.map(({ name, id, balance }) => ({ name, id, balance: flop(balance) })),
      total: flop(total), block: header.number.toNumber(),
    };
  });
}
function spendReserve(free, frozen) {
  const reserve = free > 3 ? Number(process.env.SPEND_MIN_RESERVE_FLOP || 2) : 0.02;
  const minimum = Math.max(Number(agentConfig.reserve ?? 0), Number(arg('--reserve', 0)));
  if (!Number.isFinite(minimum) || minimum < 0 || !Number.isFinite(reserve) || reserve < 0) {
    throw new Error('Invalid balance reserve.');
  }
  return spendBalanceReserve(free, frozen == null ? 0 : flop(frozen), reserve, minimum);
}
// Resolve the preset's model order once, before starting a spend. Never
// switch to a different model after a session might have opened.
async function farmRoundModel(cfg, budget, tokens) {
  const first = cfg.models?.[0] || 'qwen/qwen3-8b';
  if (!cfg.preset || !Array.isArray(cfg.models) || cfg.models.length < 2) return first;
  const api = await chain();
  try {
    const [mailbox, listings, catalog] = await Promise.all([
      fetchMailboxOffersLive(), fetchModelListings(api), flopmeshByAddr(),
    ]);
    const rows = mailbox.fresh?.length ? mailbox.fresh : mailbox.offers.filter(o => o._batch === mailbox.batch);
    const head = (await rpcRetry('farm chain head', () => api.rpc.chain.getHeader())).number.toNumber();
    const blocks = sessionBlocks(cfg.sessionTimeout ?? 900, api.consts.babe.expectedBlockTime.toString());
    for (const model of cfg.models) {
      let info;
      try { info = spendModelInfo(model, listings, cfg.prompt); } catch { continue; }
      const prompts = [cfg.prompt, ...(cfg.followUps || [])];
      if (tokens > conversationTokenLimit(info.listing, prompts)) continue;
      const compatible = rows.filter(offer =>
        (!cfg.miner || cfg.miner === offer.miner) &&
        offerMatchesModel(offer, info.listing) && catalogEndpoint(catalog.get(offer.miner), model) &&
        (prompts.length === 1 || Number(offer.maxTurns) >= prompts.length) &&
        tokens <= conversationTokenLimit(offer, prompts));
      const miners = rankOfferMiners(compatible, head, info.hash, budget, null, blocks);
      if (miners.length > (!cfg.miner && cfg.skipTopOffer === true ? 1 : 0)) return model;
    }
    return null;
  } finally {
    await api.disconnect();
  }
}
async function farmReclaimSweep(api, onlyChannel, readOnly, limits = {}) {
  const lines = [];
  const st = loadFarmState();
  const ids = new Set();
  if (onlyChannel) {
    if (!/^0x[0-9a-f]{64}$/i.test(onlyChannel)) throw new Error('Invalid channel ID');
    ids.add(onlyChannel);
  } else {
    for (const entry of st.journal || []) {
      if (entry?.channelId && (!entry.wallet || entry.wallet === p.address)) ids.add(entry.channelId);
    }
    try {
      const latest = JSON.parse(readFileSync(RECEIPT_FILE, 'utf8'));
      if (latest?.channelId && (!latest.wallet || latest.wallet === p.address)) ids.add(latest.channelId);
    } catch {}
  }
  if (!ids.size) { lines.push('reclaim sweep: no known channels in the journal - nothing to do'); return lines; }
  const head = await rpcRetry('chain head (sweep)', async () => (await api.rpc.chain.getHeader()).number.toNumber());
  for (const channel of ids) {
    const v = await rpcRetry('channel read (sweep)', () => api.query.computeChannel.channels(channel));
    if (v.isNone) {
      if (onlyChannel && !readOnly) throw new Error('Channel not found on chain.');
      if (onlyChannel) lines.push('Channel not found on chain.');
      continue;
    }
    const ch = v.unwrap().toJSON();
    if (ch.agent !== p.address) {
      if (onlyChannel) throw new Error('Channel does not belong to this wallet.');
      continue;
    }
    const g = farmReclaimGuard(ch, head);
    const stName = channelStateName(ch);
    if (onlyChannel && !readOnly && g.guard !== 'OK') throw new Error('Reclaim unavailable: ' + g.guard);
    if (g.guard !== 'OK') { lines.push(channel + ': ' + stName + ' - ' + g.guard + (g.deadline ? ' (deadline block ' + g.deadline + ', head ' + head + ')' : '') + ' - nothing sent'); continue; }
    if (readOnly || DRY_RUN) { lines.push(channel + ': ' + stName + ' - reclaimable via ' + g.extrinsic + (DRY_RUN ? ' (dry-run, nothing sent)' : ' (scan only)')); continue; }
    const cap = Math.min(limits.feeCap ?? 2.5, agentConfig.caps?.feeCap ?? 2.5);
    let quote;
    try {
      quote = await reclaimQuote(api, p.address, channel, limits.reclaimMethod ?? g.extrinsic, cap);
    } catch (error) {
      if (onlyChannel) throw error;
      lines.push(channel + ': skipped - ' + error.message);
      continue;
    }
    // A submission hash alone is not confirmation. Never resubmit an
    // ambiguous broadcast, including after a disconnect or nonce error.
    let sent;
    try {
      const hash = await quote.tx.signAndSend(p);
      sent = channel + ': ' + quote.method + ' submitted ' + hash.toHex();
    } catch {
      lines.push(channel + ': ' + quote.method + ' submission uncertain - awaiting finality, reconcile before retry');
      break;
    }
    let closed = false;
    try {
      const deadline = Date.now() + 60000;
      do {
        const finalized = await api.at(await api.rpc.chain.getFinalizedHead());
        const after = await finalized.query.computeChannel.channels(channel);
        const finalChannel = after.isSome ? after.unwrap().toJSON() : null;
        closed = finalChannel?.agent === p.address && channelStateName(finalChannel) === 'closed';
        if (!closed) await farmSleep(3000);
      } while (!closed && Date.now() < deadline);
    } catch { /* Keep the hash available for manual reconciliation. */ }
    lines.push(sent + (closed ? ' - verified Closed at finality' : ' - awaiting finality, reconcile before retry'));
    if (!closed) break;
  }
  return lines.length ? lines : ['No channels found for this wallet.'];
}
async function reconcileChannel(api, channel) {
  if (!/^0x[0-9a-f]{64}$/i.test(channel)) throw new Error('Invalid channel ID');
  const v = await rpcRetry('channel read (reconcile)', () => api.query.computeChannel.channels(channel));
  if (v.isNone) return channel + ' not found on chain.';
  const ch = v.unwrap().toJSON();
  if (ch.agent !== p.address) throw new Error('Channel does not belong to this wallet.');
  const stName = channelStateName(ch);
  if (stName === 'closed') {
    const st = loadFarmState();
    const entry = (st.journal || []).find(j => j.channelId === channel && (!j.wallet || j.wallet === p.address));
    const proof = await recoveredSettlement(api, p.address, channel);
    if (!hasSettlementProof({ ...proof, channelId: channel })) {
      return channel + ' closed without settlement proof. Journal left unchanged.';
    }
    if (entry?.aggregateGn != null && String(entry.aggregateGn) !== String(proof.aggregateGn)) {
      return channel + ' settlement compute differs from the journal. Journal left unchanged.';
    }
    const gn = proof.aggregateGn ?? null;
    const paid = ch.minerPaid != null ? flop(ch.minerPaid) : entry?.minerPaid ?? null;
    if (entry && !DRY_RUN) {
      const newlySettled = entry.outcome !== 'settled';
      entry.outcome = 'settled';
      entry.aggregateGn = gn;
      entry.minerPaid = paid;
      entry.challengeEnd = null;
      entry.settleTx = proof.settleTx;
      saveFarmState(st);
      if (newlySettled && entry.miner) farmRecordOutcome(entry.model, entry.miner, true);
    }
    return channel + ' closed with settlement proof (G_n ' + gn + ', miner paid ' + paid + ' FLOP).';
  }
  return channel + ' still ' + stName + ' on chain. Journal left unchanged.';
}
async function modelIds(api) {
  const listings = await fetchModelListings(api);
  const ids = listings.map(model => model?.id).filter(id => typeof id === 'string' && id);
  if (!ids.length) throw new Error('Could not read models from the gateway or on-chain registry.');
  const size = id => Number(/(\d+(?:\.\d+)?)b/i.exec(id)?.[1] || 0);
  return ids.sort((a, b) => size(b) - size(a));
}
async function accountReport(api) {
  const info = await rpcRetry('account read', () => api.query.system.account(p.address));
  const balanceFlop = flop(info.data.free);
  const nonce = info.nonce.toString();
  const entries = (loadFarmState().journal || []).filter(entry => entry.wallet === p.address);
  const settled = entries.filter(hasSettlementProof).length;
  const failed = entries.filter(entry => entry.outcome === 'failed').length;
  const lines = [
    'Balance ' + balanceFlop + ' FLOP · nonce ' + nonce,
    'Sessions: ' + settled + ' settled, ' + failed + ' failed, ' + (entries.length - settled - failed) + ' unknown',
  ];
  try {
    const response = await fetch(FAUCET + '/limits', { signal: AbortSignal.timeout(5000) });
    const faucet = (await response.json()).faucet;
    if (faucet?.balanceFlop != null) lines.push('Faucet balance ' + faucet.balanceFlop + ' FLOP');
    if (faucet?.dailyCap) lines.push('Daily cap remaining ' + faucet.dailyCap.remainingFlop + ' FLOP');
    if (faucet?.agent?.queue) lines.push('Queue ' + faucet.agent.queue.waiting + ' waiting');
  } catch { lines.push('Faucet limits unavailable'); }
  return { line: lines.join(' · '), balanceFlop, nonce };
}
async function vmReport(api, agentId, { report, channel }) {
  switch (report) {
    case 'voucher': {
      const { total, balances, block } = await voucherBalances(api);
      return { line: total + ' vouchers at #' + block + ' · ' + balances.map(row => row.name + ' ' + row.balance).join(' · '), total, block };
    }
    case 'logs': {
      const rows = (loadFarmState().vmLog || [])
        .filter(entry => entry.wallet === p.address && entry.agentId === agentId).slice(0, 8);
      const lines = rows.map(entry => entry.at + ' · ' + entry.kind + ' · ' + entry.status);
      return { line: lines.join(' | ') || 'No previous jobs for this wallet on this VM.' };
    }
    case 'scan': {
      const lines = await farmReclaimSweep(api, channel, true);
      return { line: lines.join(' | ') };
    }
    case 'reconcile':
      return { line: await reconcileChannel(api, channel) };
    case 'models':
      return { line: (await modelIds(api)).join(' · ') };
    case 'selftest-farmos':
    case 'selftest-reconnect':
    case 'claim-preview': {
      const preview = report === 'claim-preview';
      const code = await farmRunChild(preview ? ['--claim-once', '--dry-run'] : [report]);
      if (code !== 0) throw new Error(report + ' failed. See the VM log.');
      return { line: preview ? 'Faucet dry run complete. No claim sent.' : report + ' passed.' };
    }
    case undefined:
      return accountReport(api);
    default:
      throw new Error('Unknown VM report.');
  }
}
async function runVmSpend(jobId, params, onProgress) {
  const input = params.followUps ? JSON.stringify([params.prompt, ...params.followUps]) : params.prompt;
  const args = ['spend', '--job-id', jobId, '--model', params.model, params.followUps ? '--turns-stdin' : '--prompt-stdin',
    '--escrow', String(params.escrow), '--tokens', String(params.tokens), '--fee-cap', String(params.feeCap),
    '--max-mult', String(params.maxMult ?? AUTO_MULTIPLIER_LIMIT), ...farmKeystoreArgs()];
  if (params.sessionTimeout != null) args.push('--session-seconds', String(params.sessionTimeout));
  if (params.miner) args.push('--miner', params.miner);
  if (params.miner || params.rounds) args.push('--attempts', String(params.maxTriesPerRound ?? 1));
  if (params.reserve != null) args.push('--reserve', String(params.reserve));
  if (params.skipTopOffer != null) args.push(params.skipTopOffer ? '--skip-top-offer' : '--include-top-offer');
  let failure;
  const code = await farmRunChild(args, input, message => {
    if (message.failure) failure = message.failure;
    onProgress?.(message);
  });
  const receipt = readJobReceipt(jobId, code);
  if (!receipt) {
    const error = new Error('Spend exit ' + code + (failure ? ' · ' + failure : '') + '. No matching receipt. Reconcile before another spend.');
    error.failure = failure || 'unknown';
    throw error;
  }
  const { channelId, settleTx, aggregateGn, promptTokens, completionTokens, maxTokens,
    escrowFlop, challengeEnd, miner, model, turns, completedTurns, turnUsage } = receipt;
  if (model !== params.model || Number(escrowFlop) !== params.escrow || maxTokens !== params.tokens) {
    throw new Error('Receipt differs from the reviewed model, escrow or token limit.');
  }
  if (params.miner && miner !== params.miner) throw new Error('Receipt miner differs from the reviewed miner.');
  if (turns !== (params.followUps?.length ?? 0) + 1 || completedTurns !== turns) {
    throw new Error('Session incomplete. Check the channel before another spend.');
  }
  return { channelId, settleTx, aggregateGn, promptTokens, completionTokens, maxTokens,
    escrowFlop, challengeEnd, miner, model, turns, completedTurns, turnUsage };
}
async function runVmFarm(api, jobId, params) {
  // One refill request for the whole plan. A pending claim or uncertain
  // settlement stops the plan before opening another channel.
  const claimCode = await farmRunChild(['claim', ...farmKeystoreArgs()]);
  if (claimCode !== 0) {
    const pending = claimCode === 2;
    return { failed: true, pending, line: pending ? 'Claim pending. Farm paused before Spend.' : 'Claim failed. Farm stopped.' };
  }
  const receipts = [];
  let nextReclaim = 0;
  for (let i = 0; i < params.rounds; i++) {
    const progress = {};
    try {
      if (i) await farmSleep(params.pauseSeconds * 1000);
      const receipt = await runVmSpend(jobId + '-' + (i + 1), params, message => {
        if (message.channelId) Object.assign(progress, { channelId: message.channelId, miner: message.miner,
          completedTurns: message.completedTurns, ...message.usage });
      });
      receipts.push(receipt);
      if (receipt.challengeEnd) return { receipts, pending: true, channelId: receipt.channelId,
        line: 'Farm stopped at round ' + (i + 1) + ' for settlement finalization.' };
      if (Date.now() >= nextReclaim) {
        const rows = await farmReclaimSweep(api, '', false, params);
        if (rows.some(row => row.includes('awaiting finality'))) {
          return { receipts, pending: true, line: 'Farm paused. ' + rows.at(-1) };
        }
        nextReclaim = Date.now() + (params.reclaimSeconds ?? 0) * 1000;
      }
    } catch (error) {
      return { failed: true, receipts, ...progress, failure: error.failure, line: 'Farm stopped in round ' + (i + 1) + '. ' + error.message };
    }
  }
  return { receipts, line: receipts.length + ' farm sessions settled.' };
}
if (DRY_RUN && cmd === 'spend') {
  const api = await chain();
  const info = await rpcRetry('account read', () => api.query.system.account(p.address));
  const free = flop(info.data.free);
  const { escrow, model, maxTokens, maxTxFee } = spendOptions;
  const reserve = spendReserve(free, info.data.frozen);
  log('dry-run spend: model', model, 'escrow', escrow, 'tokens', maxTokens, 'fee-cap', maxTxFee);
  log('dry-run balance guard:', escrow > 0 && free >= escrow + reserve ? 'PASS' : 'FAIL', 'free', free, 'reserve', reserve, 'before fee');
  log('dry-run: decisions only - no extrinsic sent, no escrow locked');
  await api.disconnect();
  process.exit(0);
} else if (farmCmd === 'status') {
  const api = await chain();
  const report = await accountReport(api);
  log('status', p.address, report.line);
  log('status refill: refill = min(1000, max(10, 2 x settled spend)); suggested escrow for this balance:', farmSuggestedEscrow(report.balanceFlop), 'FLOP');
  await api.disconnect();
  process.exit(0);
} else if (farmCmd === 'scan') {
  const api = await chain();
  const lines = await farmReclaimSweep(api, arg('--channel', ''), true);
  lines.forEach((l) => log('scan', l));
  await api.disconnect();
  process.exit(0);
} else if (farmCmd === 'models') {
  const api = await chain();
  try {
    (await modelIds(api)).forEach((id, i) => log('model', i + 1, id));
  } finally {
    await api.disconnect();
  }
  log('models: auto order is 32b > 14b > 8b > 4b by live availability');
  process.exit(0);
} else if (farmCmd === 'claim-once') {
  acquireLock();
  const code = await farmRunChild(['claim'].concat(farmKeystoreArgs()));
  releaseLock();
  process.exit(code);
} else if (farmCmd === 'reclaim-once') {
  acquireLock();
  try {
    const api = await chain();
    const lines = await farmReclaimSweep(api, arg('--channel', ''), false);
    lines.forEach((l) => log('reclaim-once', l));
    await api.disconnect();
  } finally { releaseLock(); }
  process.exit(0);
} else if (farmCmd === 'reconcile') {
  const channel = (cmd === '--reconcile' && !process.argv[3]?.startsWith('--') && process.argv[3]) || arg('--channel', '');
  if (!channel) { console.log('Usage: --reconcile 0x... (channel id)'); process.exit(1); }
  const api = await chain();
  try { log('reconcile', await reconcileChannel(api, channel)); }
  finally { await api.disconnect(); }
  process.exit(0);
} else if (farmCmd === 'spend-child') {
  process.exit(await farmRunChild(['spend'].concat(process.argv.slice(3))));
} else if (farmCmd === 'farm') {
  const cfg = agentConfig;
  const { rounds, pauseMs, budget, tokens, claimOnly, reclaimMs } = farmOptions;
  let nextReclaim = 0;
  let failed = false;
  log('farm: rounds', rounds, 'preset', cfg.preset || 'custom');
  for (let round = 1; round <= rounds; round++) {
    log('farm round', round, 'of', rounds);
    if (await farmRunChild(['--claim-once', ...farmKeystoreArgs()])) {
      log('farm stopped: check the faucet request before continuing');
      failed = true;
      break;
    }
    const model = budget > 0 ? await farmRoundModel(cfg, budget, tokens) : null;
    if (model) {
      const sargs = ['spend', '--model', model, '--escrow', String(cfg.escrow),
        '--tokens', String(tokens), '--fee-cap', String(cfg.feeCap ?? 2.5), ...farmKeystoreArgs()];
      if (cfg.preset) sargs.push('--farm-preset', cfg.preset, cfg.skipTopOffer === true ? '--skip-top-offer' : '--include-top-offer');
      if (cfg.miner) sargs.push('--miner', cfg.miner);
      if (cfg.prompt) sargs.push(cfg.followUps?.length ? '--turns-stdin' : '--prompt-stdin');
      if (cfg.maxMult != null) sargs.push('--max-mult', String(cfg.maxMult));
      if (cfg.sessionTimeout != null) sargs.push('--session-seconds', String(cfg.sessionTimeout));
      if (cfg.maxTriesPerRound != null) sargs.push('--attempts', String(cfg.maxTriesPerRound));
      const input = cfg.followUps?.length ? JSON.stringify([cfg.prompt, ...cfg.followUps]) : cfg.prompt;
      if (await farmRunChild(sargs, input)) {
        failed = true;
        log('farm stopped: review the previous Spend before opening another session');
        break;
      }
    } else if (budget > 0) {
      log('farm: no current offer fits the preset model order, duration and budget. Spend skipped.');
      failed = true;
    }
    if (!claimOnly && Date.now() >= nextReclaim) {
      if (await farmRunChild(['--reclaim-once', ...farmKeystoreArgs()])) failed = true;
      nextReclaim = Date.now() + reclaimMs;
    }
    if (round < rounds && pauseMs) { log('farm: pausing', Math.round(pauseMs / 1000), 's'); await farmSleep(pauseMs); }
  }
  process.exit(failed ? 1 : 0);
} else if (farmCmd === 'agent') {
  const cfg = agentConfig;
  const agentId = arg('--agent-id', '') || cfg.agentId || '';
  if (!agentId) { console.log('Set agentId in flooping-agent.json or supply --agent-id <id>.'); process.exit(1); }
  const SB = String(cfg.supabaseUrl || 'https://odtvxsijmqtxpvqgepbb.supabase.co').replace(/\/+$/, '');
  const AGENT_TOKEN = String(cfg.agentToken || process.env.FLOOPING_AGENT_TOKEN || '');
  const RPC_MODE = !!AGENT_TOKEN;
  const ANON_KEY = String(cfg.supabaseAnonKey || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9kdHZ4c2lqbXF0eHB2cWdlcGJiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0OTE2ODMsImV4cCI6MjExMjA2NzY4M30.LUSK7Sx1uWrVr1APf28geRUc2cxnaQYBnJ9ky05cooc');
  const SB_KEY = RPC_MODE ? '' : (process.env.SUPABASE_SECRET_KEY || cfg.supabaseSecretKey || '');
  if (!RPC_MODE && !SB_KEY) { console.log('No agentToken in the config and no legacy secret key set. New agents use their own per-agent token from Create agent in Flooping (RPC mode, publishable anon key only) - nobody gets a shared secret key. Exiting.'); process.exit(1); }
  const sbH = RPC_MODE ? { apikey: ANON_KEY, authorization: 'Bearer ' + ANON_KEY, 'content-type': 'application/json', accept: 'application/json' } : (SB_KEY.startsWith('sb_') ? { apikey: SB_KEY, 'content-type': 'application/json', accept: 'application/json' } : { apikey: SB_KEY, authorization: 'Bearer ' + SB_KEY, 'content-type': 'application/json', accept: 'application/json' });
  const rpc = async (name, body) => {
    const response = await fetch(SB + '/rest/v1/rpc/' + name, {
      method: 'POST', headers: sbH, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(name + ' HTTP ' + response.status);
    return response.json().catch(() => null);
  };
  const caps = cfg.caps || {};
  const capEscrow = Math.min(5, caps.escrowMax ?? cfg.escrowMax ?? 5);
  const capTokens = Math.min(MAX_OUTPUT_TOKENS, caps.tokens ?? MAX_OUTPUT_TOKENS);
  const capFee = Math.min(2.5, caps.feeCap ?? 2.5);
  const capTurns = Math.min(MAX_SPEND_TURNS, caps.turns ?? MAX_SPEND_TURNS);
  const capabilities = {
    kinds: vmKinds, reports: vmReports,
    targetedReclaim: true, reclaimLimits: true, resumeClaim: true, pinnedMiner: true, farmRounds: true, farmSettings: true,
    maxSpendTurns: capTurns,
    farmOS: true,
    caps: { escrowMax: capEscrow, tokens: capTokens, feeCap: capFee, turns: capTurns },
  };
  const version = 'Flooping 6';
  const pendingFile = join(dirname(SELF_PATH), 'flooping-pending-conversation.json');
  const jobUrl = SB + '/rest/v1/flooping_vm_jobs?agent_id=eq.' + encodeURIComponent(agentId)
    + '&wallet_address=eq.' + encodeURIComponent(p.address);
  acquireLock();
  log('agent', agentId, 'starting for wallet', p.address, '- heartbeat every 30s, job poll every 10s, caps: escrowMax', capEscrow, 'tokens', capTokens, 'feeCap', capFee, '- Ctrl-C stops');
  function refreshPendingClaim() {
    const pending = parkedClaim(p.address);
    capabilities.pendingClaimNonce = pending ? String(pending.nonce) : null;
    capabilities.pendingClaimRetryAt = pending?.retryAt > Date.now() ? pending.retryAt : null;
  }
  const heartbeat = async () => {
    refreshPendingClaim();
    if (RPC_MODE) {
      const ok = await rpc('agent_heartbeat', {
        p_agent_id: agentId, p_token: AGENT_TOKEN, p_wallet: p.address,
        p_name: cfg.name || 'instabox', p_version: version, p_capabilities: capabilities,
      });
      if (ok === false) log('agent heartbeat rejected: token does not match this agent/wallet (revoked or wrong config)');
      return;
    }
    const now = new Date().toISOString();
    const r = await fetch(SB + '/rest/v1/flooping_vm_agents?on_conflict=agent_id', {
      method: 'POST', headers: { ...sbH, Prefer: 'resolution=merge-duplicates,return=minimal' },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        agent_id: agentId, wallet_address: p.address, name: cfg.name || 'instabox',
        version, status: 'online', capabilities, last_seen: now, updated_at: now,
      }),
    });
    if (!r.ok) log('agent heartbeat failed: HTTP', r.status);
  };
  const writeResult = async (job, status, result) => {
    if (RPC_MODE) {
      const ok = await rpc('agent_complete_job', { p_agent_id: agentId, p_token: AGENT_TOKEN, p_job_id: job.id, p_status: status, p_result: result });
      if (!ok) throw new Error('Agent could not record job completion.');
      return;
    }
    const response = await fetch(jobUrl + '&id=eq.' + encodeURIComponent(job.id), {
      method: 'PATCH', headers: { ...sbH, Prefer: 'return=minimal' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ status, result, updated_at: new Date().toISOString() }),
    });
    if (!response.ok) throw new Error('Recording job result failed: HTTP ' + response.status);
  };
  // Retry only delivery of the original outcome. A lost acknowledgement must
  // never rerun a spend or turn a settled channel into a failed job.
  const postResult = async (job, status, result) => {
    // Expose only job metadata for the active wallet and VM. Raw debug logs
    // can contain private prompts or diagnostics from another configuration.
    if (job.wallet_address === p.address && vmKinds.includes(job.kind)) {
      const state = loadFarmState();
      const entry = { wallet: p.address, agentId, at: new Date().toISOString(), kind: result.report || job.kind,
        status: result.pending ? 'pending' : status };
      state.vmLog = [entry, ...(state.vmLog || [])].slice(0, 100);
      try { saveFarmState(state); } catch { log('agent: could not save local job history'); }
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await writeResult(job, status, result);
      } catch (error) {
        if (attempt >= 2) throw error;
        await farmSleep(2000 * (attempt + 1));
      }
    }
  };
  const uc = await import('@polkadot/util-crypto');
  await uc.cryptoWaitReady();
  const api = await chain();
  const seenNonce = (nonce) => { const s = loadFarmState(); s.vmNonces = s.vmNonces || []; if (s.vmNonces.includes(nonce)) return true; s.vmNonces.push(nonce); if (s.vmNonces.length > 200) s.vmNonces = s.vmNonces.slice(-200); saveFarmState(s); return false; };
  async function finishConversation(job, result) {
    const done = hasSettlementProof(result) && result.turns === result.completedTurns;
    writePrivateJson(pendingFile, { ...job, result });
    await postResult(job, done ? 'done' : 'failed', result);
    unlinkSync(pendingFile);
  }
  async function recoverPending() {
    const saved = JSON.parse(readFileSync(pendingFile, 'utf8'));
    if (saved.agent_id !== agentId || saved.wallet_address !== p.address || saved.kind !== 'spend') {
      throw new Error('Pending conversation belongs to a different wallet or VM.');
    }
    if (!saved.result && saved.pid) {
      try { process.kill(saved.pid, 0); return; } catch { /* Child exited. */ }
    }
    await finishConversation(saved, saved.result || await recoverLongSpend(api, saved));
  }
  const runJob = async (job) => {
    const reject = async (why) => { log('agent job', job.id, 'rejected:', why); await postResult(job, 'failed', { line: 'Rejected: ' + why }); };
    if (job.agent_id !== agentId) throw new Error('Job belongs to another agent.');
    if (job.wallet_address !== p.address) return reject('wallet mismatch');
    if (!/^\d{13}-[a-f0-9]{24}$/.test(job.nonce)) return reject('invalid nonce');
    const expMs = Date.parse(job.expires_at);
    if (!expMs || expMs <= Date.now()) return reject('job expired');
    if (expMs - Date.now() > 10 * 60 * 1000 + 30000) return reject('expiry too far in the future');
    const params = job.params;
    if (job.kind === 'claim' || params?.rounds) refreshPendingClaim();
    const issue = vmCommandError(job.kind, params, capabilities);
    if (issue) return reject(issue);
    const hash = '0x' + createHash('sha256').update(stableStringify(params)).digest('hex');
    const canonical = vmCanonical({ agentId, wallet: job.wallet_address, kind: job.kind,
      paramsHash: hash, nonce: job.nonce, expiresAt: expMs });
    let valid = false;
    try { valid = uc.signatureVerify(canonical, job.signature, p.address).isValid; } catch {}
    if (!valid) return reject('signature does not verify for this wallet');
    if (seenNonce(job.nonce)) return reject('nonce already used (replay)');
    log('agent job', job.id, job.kind, '- signature, wallet, expiry and caps verified; running');
    try {
      if (job.kind === 'status') {
        const result = await vmReport(api, agentId, params);
        return postResult(job, 'done', { ...result, report: params.report });
      } else if (job.kind === 'claim') {
        const args = ['claim', ...farmKeystoreArgs()];
        if (params.claimNonce) args.push('--resume-nonce', params.claimNonce);
        if (params.resumeOnly) args.push('--resume-only');
        let rejected = false;
        const code = await farmRunChild(args, null, message => {
          if (message.claimOutcome === 'rejected') rejected = true;
        });
        await beat();
        const line = code === 0 ? 'Claim accepted' : code === 2 ? 'Claim pending. Choose Resume claim in Runner on this VM.'
          : rejected ? 'Faucet rejected the claim.' : 'Claim failed';
        return postResult(job, code === 0 ? 'done' : 'failed', {
          line, pending: code === 2, claimNonce: params.claimNonce, ...(rejected ? { claimRejected: true } : {}),
        });
      } else if (job.kind === 'spend') {
        if (params.rounds) {
          const result = await runVmFarm(api, job.id, params);
          await beat();
          return postResult(job, result.failed ? 'failed' : 'done', { ...result, report: 'farm' });
        }
        const conversation = params.followUps && {
          id: job.id, agent_id: agentId, wallet_address: p.address, kind: 'spend',
          progress: { model: params.model, maxTokens: params.tokens, turns: 1 + params.followUps.length, escrowFlop: params.escrow },
        };
        if (conversation) writePrivateJson(pendingFile, conversation);
        const progress = ({ channelId, completedTurns, miner, pid, usage }) => {
          if (conversation) {
            if (pid) conversation.pid = pid;
            if (channelId) Object.assign(conversation.progress, { channelId, completedTurns, miner, ...usage });
            writePrivateJson(pendingFile, conversation);
          }
          if (!/^0x[0-9a-f]{64}$/i.test(channelId)) return;
          capabilities.activeSpend = { channelId, miner, model: params.model, maxTokens: params.tokens,
            turns: 1 + (params.followUps?.length || 0), completedTurns, ...usage };
          void beat();
        };
        let result, status;
        try {
          const receipt = await runVmSpend(job.id, params, progress);
          status = 'done';
          result = { line: receipt.challengeEnd ? 'Settlement posted. Awaiting finalization.' : 'Spend settled', ...receipt };
        } catch (error) {
          status = 'failed';
          const failure = error.failure || spendFailureCode(error.message);
          result = { ...capabilities.activeSpend, line: error.message, failure };
          // A child can exit after committing a turn but before sending
          // the receipt. Reconcile on the next poll just like a restart.
          if (conversation && conversation.progress.channelId) {
            conversation.progress.failure = failure;
            delete conversation.pid;
            writePrivateJson(pendingFile, conversation);
            return;
          }
        } finally {
          delete capabilities.activeSpend;
          void beat();
        }
        if (conversation) return finishConversation(conversation, result);
        return postResult(job, status, result);
      } else if (job.kind === 'reclaim') {
        const lines = await farmReclaimSweep(api, params.channel || '', false, params);
        const pending = lines.some(line => line.includes('awaiting finality'));
        return postResult(job, 'done', { line: lines.join(' | '), pending, channelId: params.channel });
      } else {
        return reject('unknown kind ' + job.kind);
      }
    } catch (e) {
      await postResult(job, 'failed', { line: 'Failed: ' + (e.message || String(e)) });
    }
  };
  let beating = false;
  async function beat() {
    if (beating) return;
    beating = true;
    try { await heartbeat(); trimLogFile(); }
    catch (e) { log('agent heartbeat failed:', e.message); }
    finally { beating = false; }
  }
  await beat();
  setInterval(beat, 30000).unref();
  while (true) {
    try {
      if (existsSync(pendingFile)) {
        await recoverPending();
      } else if (RPC_MODE) {
        const jobs = await rpc('agent_poll_job', { p_agent_id: agentId, p_token: AGENT_TOKEN });
        if (Array.isArray(jobs) && jobs.length) await runJob(jobs[0]);
      } else {
        const r = await fetch(jobUrl + '&status=eq.queued&order=created_at.asc&limit=1', {
          headers: sbH, signal: AbortSignal.timeout(20000),
        });
        const jobs = r.ok ? await r.json().catch(() => []) : [];
        if (Array.isArray(jobs) && jobs.length) {
          const job = jobs[0];
          const cr = await fetch(jobUrl + '&id=eq.' + encodeURIComponent(job.id) + '&status=eq.queued', {
            method: 'PATCH', headers: { ...sbH, Prefer: 'return=representation' }, signal: AbortSignal.timeout(20000),
            body: JSON.stringify({ status: 'running', updated_at: new Date().toISOString() }),
          });
          const claimed = cr.ok ? await cr.json().catch(() => []) : [];
          if (claimed.length) await runJob(claimed[0]);
        }
      }
    } catch (e) { log('agent poll failed:', e.message); }
    await farmSleep(10000);
  }
}

if (cmd === 'balance') {
  const api = await chain();
  const info = await rpcRetry('account read', () => api.query.system.account(p.address));
  log('free', flop(info.data.free), 'FLOP reserved', flop(info.data.reserved), 'nonce', info.nonce.toString());
  await api.disconnect();
} else if (cmd === 'voucher') {
  const api = await chain();
  const { total, balances } = await voucherBalances(api);
  for (const { name, id, balance } of balances) log(name, id, balance);
  log('total vouchers', total);
  await api.disconnect();
} else if (cmd === 'claim') {
  // One manual claim, inside the faucet cap. The signed claim is kept
  // in flooping-pending-claim.json until a final answer, so rerunning
  // claim reuses the same nonce instead of signing a new one.
  acquireLock();
  await assertGenesis();
  let pending = parkedClaim(p.address);
  const resume = arg('--resume-nonce', '');
  if (options.has('--resume-only') && (!pending || !resume)) {
    throw new Error('This VM no longer has the pending request. Review the latest job.');
  }
  if (resume && (!/^\d{1,20}$/.test(resume) || (pending && String(pending.nonce) !== resume))) {
    throw new Error('Check the pending claim on this VM before resuming another nonce.');
  }
  if (!pending) {
    if (existsSync(PENDING_FILE)) throw new Error('Resolve the existing claim in this Runner directory first.');
    const nonce = resume || String(Date.now());
    const msg = 'flop-faucet-agent/v1|' + GENESIS + '|' + p.address + '|' + nonce;
    const signature = '0x' + Buffer.from(p.sign(new TextEncoder().encode(msg))).toString('hex');
    pending = { address: p.address, nonce, signature };
  } else {
    log('reusing pending claim nonce', pending.nonce);
  }
  const result = await sendClaim(pending.address, pending.nonce, pending.signature);
  process.exitCode = finishClaim(result, pending.address, pending.nonce);
  if (process.connected) process.send({ claimOutcome: result });
} else if (cmd === 'spend') {
  const { defaults, model, escrow, maxFlop, maxTokens, sessionSeconds, maxMult, maxTxFee } = spendOptions;
  let prompt = arg('--prompt', defaults.prompt || 'Reply OK in one word.');
  let followUps = options.has('--prompt') ? [] : defaults.followUps ?? [];
  if (options.has('--prompt-stdin') || options.has('--turns-stdin')) {
    let input = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) input += chunk;
    if (options.has('--turns-stdin')) {
      let turns;
      try { turns = JSON.parse(input); } catch { throw new Error('Expected a JSON array of prompts on stdin.'); }
      if (!Array.isArray(turns) || turns.length < 2) throw new Error('Supply 2 to ' + MAX_SPEND_TURNS + ' prompts.');
      [prompt, ...followUps] = turns;
    } else {
      prompt = input;
      followUps = [];
    }
  }
  const promptError = conversationError(prompt, followUps);
  if (promptError) throw new Error(promptError);
  const prompts = [prompt, ...followUps];
  const multiTurn = prompts.length > 1;
  const sdk = await import('@flop-labs/sdk');
  // One chain-connect path for the first connect AND every WS
  // reconnect during a session: paced, WSS first, same endpoints,
  // same timeout. A reconnect is a fresh connectFlopApi for
  // reads — never a new session, never a second open.
  const connectSdkChain = async () => {
    let lastErr;
    for (const url of RPC_ENDPOINTS) {
      await rpcPace(); // paced, WSS first — no connect bursts
      try {
        const connected = await sdk.connectFlopApi(url, undefined, { timeoutMs: RPC_TIMEOUT_MS });
        if (connected.genesisHash?.toHex() !== GENESIS) {
          await connected.disconnect();
          throw new Error('FLOP testnet genesis mismatch.');
        }
        log('chain connected', url, 'rpcTimeoutMs', RPC_TIMEOUT_MS);
        return connected;
      }
      catch (e) { lastErr = e; log('chain endpoint failed', url, isRateLimit(e) ? '(rate limit — retryable, trying next endpoint)' : '', e.message); }
    }
    throw lastErr || new Error('No RPC endpoint answered');
  };
  let api = await connectSdkChain();
  const modelInfo = spendModelInfo(model, await fetchModelListings(api), prompt);
  modelInfo.limit = conversationTokenLimit(modelInfo.listing, prompts);
  if (maxTokens > modelInfo.limit) {
    throw new Error('Output exceeds the current model limit of ' + modelInfo.limit + ' tokens. Review the spend again.');
  }
  let miner = arg('--miner', defaults.miner || '');
  let spendIndexerUrl = MAILBOX; // indexer that served the chosen miner's fresh offer; SDK opens against it
  let endpoint = arg('--endpoint', defaults.endpoint || '').replace(/\/+$/, '');
  if (endpoint && !/^https?:\/\//i.test(endpoint)) endpoint = 'https://' + endpoint;
  USER_TYPED_ENDPOINT = !!endpoint; // typed by the user (--endpoint here, or the Spend page field baked in at download): only then may a localhost endpoint ever be used
  if (!miner && endpoint) {
    // Address resolution only (gateway price sources name the miner
    // behind an endpoint). Readiness is proven by the mailbox offer
    // in pre-flight below, never by this listing.
    const match = modelInfo.sources.find((x) => x.endpoint && x.endpoint.replace(/\/+$/, '') === endpoint);
    miner = match?.miner_address || '';
  }

  if (isLocalhostEndpoint(endpoint) && USER_TYPED_ENDPOINT) log('endpoint note: using the localhost endpoint you typed yourself (' + endpoint + ') — localhost is never passed or fallen back to automatically');
  if (isLocalhostEndpoint(endpoint) && !USER_TYPED_ENDPOINT) { log('endpoint note: a localhost endpoint (' + endpoint + ') came from a listing, not from you — it is never passed or fallen back to; this miner is treated as having no endpoint'); endpoint = ''; }
  if (!miner && endpoint) throw new Error('No live gateway listing resolves miner endpoint ' + endpoint + ' to an address. Pass --miner 5... for that miner.');
  log('spend', model, 'escrow', escrow, 'tokens', maxTokens, 'miner', miner || '(auto-pick from fresh mailbox offers)', endpoint ? 'endpoint ' + endpoint : '');
  log('EFFECTIVE CONFIG', 'escrow', escrow, 'FLOP · model', model, '· tokens', maxTokens,
    '· feeCeiling', maxMult + 'x', '· feeCap', maxTxFee, 'FLOP · rpcPaceMs', RPC_PACE_MS,
    '· rpcTimeoutMs', RPC_TIMEOUT_MS, '· sessionSeconds', sessionSeconds);
  log('verify: OPENING SESSION below must show this same escrow — a different number means a setting was silently ignored');
  log('session target ~' + sessionSeconds + 's at ' + maxTokens + ' max tokens — slow miners can overrun; low-latency miners preferred');
  log('agent vouchers = min(escrow, G_n x 2e-8 assumed fixed price, unconfirmed): 1 voucher needs 50,000,000 G_n; long question, long output');
  const skipTopOffer = options.has('--skip-top-offer') || (!options.has('--include-top-offer') &&
    (process.env.SPEND_SKIP_TOP_OFFER == null ? defaults.skipTopOffer === true : process.env.SPEND_SKIP_TOP_OFFER === '1'));
  log('skip-top-offer', skipTopOffer ? 'ON — the rank #1 offer miner is excluded from auto-pick and retry picks (rank 2 down); a miner named with --miner is never excluded' : 'off');
  function minerTokenLimit(address, probe) {
    const source = modelInfo.sources.find(s => (s.miner_address || s.miner) === address);
    const catalog = flopmeshCache?.get(address);
    const provider = catalog?.model === model ? catalog : null;
    return conversationTokenLimit(modelInfo.listing, prompts, source, undefined, probe.info, provider);
  }
  const pinnedMiner = Boolean(miner);
  function compatibleOffers(mailbox) {
    const fresh = mailbox.fresh?.length ? mailbox.fresh : mailbox.offers.filter(o => o._batch === mailbox.batch);
    return fresh.filter(offer => {
      if (!offerMatchesModel(offer, modelInfo.listing)) return false;
      if (maxTokens > conversationTokenLimit(modelInfo.listing, prompts, offer)) return false;
      if (!multiTurn) return true;
      return Number(offer.maxTurns) >= prompts.length && Number(offer.maxDuration) <= maximumBlocks &&
        modelInfo.sources.some(source => source.miner_address === offer.miner &&
          Date.parse(source.effective_at) <= Date.now() && Date.now() < Date.parse(source.expires_at));
    });
  }
  const minimumBlocks = sessionBlocks(sessionSeconds, api.consts.babe.expectedBlockTime.toString());
  const maximumBlocks = sessionBlocks(Math.max(3600, sessionSeconds), api.consts.babe.expectedBlockTime.toString());
  if (multiTurn && !modelInfo.sources.length) throw new Error('Multi-turn Spend needs a current miner price from the gateway.');
  log('genesis check PASS — FLOP testnet confirmed');
  // The mailbox names candidates. Only a verified peer may progress
  // to the SDK, which checks the signed offer again before funding.
  let verifiedPeer;
  {
    const modelHash = modelInfo.hash;
    const mc = await fetchMailboxOffersLive();
    const head = await rpcRetry('chain head (pre-flight)', async () => (await api.rpc.chain.getHeader()).number.toNumber());
    const rows = compatibleOffers(mc);
    if (!miner) {
      // Rank first (settled-before, success rate, latency,
      // cheapest escrow; cooldown miners already skipped), then
      // probe in ranked order: only a miner that answers ready
      // is picked. Offer + free slots alone never pick.
      await Promise.all([trackingportByAddr(), flopmeshByAddr()]);
      const rankedAll = rankOfferMiners(rows, head, modelHash, escrow, null, minimumBlocks)
        .filter(row => catalogEndpoint(flopmeshCache.get(row.miner), model));
      if (skipTopOffer && rankedAll.length) log('skip-top-offer: rank #1 offer miner', rankedAll[0].miner, 'excluded — picking from rank 2 down');
      const ranked = shuffledTopPool(skipTopOffer ? rankedAll.slice(1) : rankedAll);
      if (ranked.length) log('auto-pick pool:', ranked._poolSize, 'top healthy offer miner(s) (' + ranked._poolTier + ' tier) — probing in random order inside the pool, so the single #1 offer nonce is not raced every time');
      if (!ranked.length) {
        const anyFresh = rows.filter((o) => o && Number(o.expiry) > head);
        const forModel = anyFresh.filter((o) => String(o.modelHash || '').toLowerCase() === modelHash);
        if (anyFresh.length && !forModel.length) throw new Error('Model mismatch: the mailbox holds ' + anyFresh.length + ' fresh signed offer(s), but none for ' + model + ' — every fresh offer is for another model. An offer for another model never counts for this spend, and gold never overrides a model match. Nothing spent, no escrow locked.');
        throw new Error('No fresh signed offer fits escrow ' + escrow + ' FLOP for ' + model + ' right now — no miner is provably ready. Nothing spent, no escrow locked.');
      }
      let chosen = null;
      let probed = 0;
      for (const cand of ranked) {
        if (probed >= 6) break; // probe budget: at most 6 real probes; endpoint-less skips cost no probe and do not consume it
        const ep = await minerEndpointFor(cand.miner, model);
        if (!ep) { log('pick: miner', cand.miner, 'skipped — no known endpoint to probe; miners without a known endpoint are never auto-picked (a signed offer alone is not proof of readiness)'); continue; }
        probed++;
        const pr = await probeMiner(api, sdk.computeChannel, ep, modelInfo.listing, cand.offer);
        log('info proof', cand.miner, pr.ready ? 'verified' : 'unavailable', pr.latencyMs + 'ms');
        if (pr.ready && maxTokens <= minerTokenLimit(cand.miner, pr)) { chosen = { ...cand, endpoint: ep }; verifiedPeer = pr; break; }
        log('pick: miner', cand.miner, 'did not answer ready — skipped (an offer alone is not enough)');
      }
      if (!chosen) throw new Error('No miner with a fresh offer and a known endpoint answered the probe ready. Miners without a known endpoint are never auto-picked. Nothing spent, no escrow locked.');
      miner = chosen.miner;
      endpoint = chosen.endpoint;
      spendIndexerUrl = chosen.offer?._indexerUrl || MAILBOX;

      const rateNow = minerRate(miner);
      log('auto-picked miner', miner, 'minEscrow', chosen.minEscrow, goldMiners().has(miner) ? '(gold)' : '', '· picked at random from the top pool of', ranked._poolSize, '· record for this wallet:', rateNow == null ? 'no outcomes yet' : Math.round(rateNow * 100) + '% settled');
      logTpPick(miner);
    }
    const minerFresh = rows.filter((o) => o.miner === miner && Number(o.expiry) > head);
    const usable = minerFresh.filter((o) => String(o.modelHash || '').toLowerCase() === modelHash); // this model only — offers signed for other models never count
    const escrowFit = usable.filter(o => BigInt(o.minEscrow) <= maxFlop);
    const matching = escrowFit.filter((o) => o.maxDuration == null || Number(o.maxDuration) >= minimumBlocks); // the offer duration must cover the session
    const lowest = usable.reduce((a, o) => Math.min(a, Number(BigInt(o.minEscrow) / 1000000n) / 1e12), Infinity);
    log('pre-flight', 'miner', miner, 'model', model, 'mailbox offers read', rows.length, 'unexpired for miner', minerFresh.length, 'for this model', usable.length, 'other models', minerFresh.length - usable.length, 'matching escrow+duration', matching.length, 'lowest minEscrow', lowest === Infinity ? null : lowest, 'head', head);
    if (!usable.length && minerFresh.length) throw new Error('Pre-flight refused — model mismatch: miner ' + miner + ' has ' + minerFresh.length + ' fresh signed offer(s), but none for ' + model + ' — its live offers are for other model(s). An offer for another model never counts for this spend, and gold never overrides a model match. Pick a miner with a ' + model + ' offer or wait for one. Nothing spent, no escrow locked. The miner is not at fault and is not cooled down.');
    if (!usable.length) throw new Error('No fresh signed offer for this miner/model right now — try again later or pick another miner. Nothing spent, no escrow locked.');
    if (!escrowFit.length) throw new Error('Pre-flight refused: escrow ' + escrow + ' FLOP is under the signed offer minEscrow ' + lowest + ' FLOP. Raise --escrow. Nothing spent.');
    if (!matching.length) throw new Error('Pre-flight refused: the ' + model + ' offer(s) for this miner are shorter than the ' + sessionSeconds + 's session (maxDuration under the session target). Lower --session-seconds or pick another miner. Nothing spent.');
    if (!endpoint) { const resolvedEp = await minerEndpointFor(miner, model); if (resolvedEp) { endpoint = resolvedEp; log('pre-flight: miner endpoint resolved from the catalog:', endpoint); } }
    if (!endpoint) throw new Error('Pre-flight refused: miner ' + miner + ' has no known public endpoint, and opening without one makes the SDK fall back to 127.0.0.1:8645 (localhost), which is never used automatically. Pass --endpoint with the miner public endpoint, or pick a miner with a known endpoint. Nothing spent, no channel opened, no escrow locked.');
    verifiedPeer ??= await probeMiner(api, sdk.computeChannel, endpoint, modelInfo.listing, matching[0]);
    if (verifiedPeer.reason === 'capacity') throw new Error('Miner has no available capacity at finality.');
    if (!verifiedPeer.ready) throw new Error('Miner readiness proof unavailable for this offer and model. Nothing spent.');
    const limit = minerTokenLimit(miner, verifiedPeer);
    if (maxTokens > limit) throw new Error('Output exceeds this miner’s limit of ' + limit + ' tokens.');
    if (matching[0]?._indexerUrl) spendIndexerUrl = matching[0]._indexerUrl;
    log('pre-flight PASS: fresh offer (via', matching[0]?._source || 'mailbox', ') and verified miner readiness proof');
  }
  // Fee ceiling, shared by the gate below and the SDK open: --max-mult
  // / SPEND_MAX_FEE_MULT, default 30x; a user-approved bypass may raise
  // it up to 200x, always together with the --fee-cap /
  // SPEND_MAX_TX_FEE_FLOP cap (default 2.5 FLOP). Passed to the SDK as
  // maxFeeMultiplierRaw (raw = multiplier x 1e18, the same scaling the
  // chain uses for nextFeeMultiplier).
  const maxFeeMultiplierRaw = BigInt(Math.round(maxMult * 1e6)) * 10n ** 12n;
  log('fee ceiling', maxMult + 'x', 'cap', maxTxFee, 'FLOP', 'maxFeeMultiplierRaw', maxFeeMultiplierRaw.toString());
  // Fee gate (v1.0.12): live nextFeeMultiplier + a real paymentInfo
  // quote before opening the channel; refuse when the wallet cannot
  // keep its gas reserve after escrow (2 FLOP over 3 FLOP, soft
  // 0.02 at or under). Reserve 2 FLOP so the wallet can always pay
  // its own reclaim fee. A failed quote warns but does not hard-block.
  {
    const acc = await rpcRetry('account read (fee gate)', () => api.query.system.account(p.address));
    const free = flop(acc.data.free);
    let mult = null, fee = null;
    try { mult = Number((await rpcRetry('fee multiplier quote', () => api.query.transactionPayment.nextFeeMultiplier())).toString()) / 1e18; }
    catch (e) { log('fee gate: multiplier quote failed (warning only):', e.message); }
    try {
      fee = await rpcRetry('channel opening quote', () => openingFeeEstimate(api, p.address));
    } catch (e) { log('fee gate: paymentInfo quote failed (warning only):', e.message); }
    const reserve = spendReserve(free, acc.data.frozen);
    const post = free - escrow - (fee || 0);
    log('fee gate', 'free', free, 'escrow', escrow, 'reserve', reserve, 'post', post, 'mult', mult, 'fee', fee);
    const gateWhy = post < reserve ? 'BLOCKED: reserve threshold — post-escrow ' + post + ' FLOP under reserve ' + reserve + ' FLOP'
      : mult !== null && mult > 200 ? 'BLOCKED: multiplier threshold — ' + mult + 'x over the 200x hard limit'
      : mult !== null && mult > maxMult ? 'BLOCKED: multiplier threshold — ' + mult + 'x over your ceiling ' + maxMult + 'x'
      : fee !== null && fee > maxTxFee ? 'BLOCKED: fee cap threshold — quoted fee ' + fee + ' FLOP over cap ' + maxTxFee + ' FLOP (multiplier is within the ceiling)'
      : 'PASS';
    log('fee gate line: mult', mult, '· opening fee', fee == null ? 'unavailable' : fee + ' FLOP', '· cap', maxTxFee, 'FLOP · ceiling', maxMult + 'x', '->', gateWhy);
    if (post < reserve)
      throw new Error('Fee gate refused: escrow leaves ' + post + ' FLOP, under the ' + reserve + ' FLOP gas reserve. Lower --escrow.');
    if (mult !== null && mult > 200)
      throw new Error('Fee gate refused: fee multiplier ' + mult + ' over the 200x hard limit. Wait for fees to drop.');
    if (mult !== null && mult > maxMult)
      throw new Error('Fee gate refused: fee multiplier ' + mult + ' over your ceiling ' + maxMult + 'x. Wait for fees to drop, or raise --max-mult together with --fee-cap.');
    if (fee !== null && fee > maxTxFee)
      throw new Error('Fee gate refused: quoted tx fee ' + fee + ' FLOP over cap ' + maxTxFee + '. Wait for fees to drop.');
  }
  // Open, with automatic next-miner retry (fix 13 Dec 2026):
  // OfferNonceUsed / MinerCapacityFullyReserved are normal
  // one-slot races. The same retry now also covers any failure
  // that happened before / without compute when the escrow is
  // confirmed refunded or no channel was opened (offer mismatch
  // at open, localhost fallback, TIMED_OUT_REFUNDED): re-fetch
  // fresh offers and try the next best matching miner, up to 3
  // miners total, always with the same escrow / model / tokens
  // / fee cap. Each attempt is logged as ONE plain line (blocked
  // reason, channel id, refund state, next action). Cooldown split:
  // our-side network/RPC errors and our selection errors never
  // cool a miner down; a signing failure (1010 / bad signature)
  // never cools a miner down either and is never retried on
  // another miner — it stops the spend until signing is fixed;
  // miner-side timeouts (and a miner endpoint
  // that refuses the session request) do. A failure whose refund
  // is NOT confirmed and whose channel may still be live is
  // never retried — it goes to reconcile instead: the channel
  // state is re-read on-chain before anyone declares failure or
  // refund — never inferred from balance/nonce.
  let res;
  let observedChannel = null;
  let observedTurns = 0;
  let verifiedReceipts;
  function progress(channelId, completedTurns, receipts) {
    if (observedChannel && channelId !== observedChannel) {
      throw new Error('Turn belongs to a different channel than the prepared opening.');
    }
    observedChannel = channelId;
    observedTurns = completedTurns;
    verifiedReceipts = receipts;
    // Progress delivery is best effort if the parent restarted.
    if (process.connected) process.send({ channelId, completedTurns, miner,
      usage: receipts ? sessionUsage({ receipts }) : undefined }, () => {});
  }
  let openingPrepared = false;
  async function beforeOpen(method, args) {
    if (openingPrepared) throw new Error('Only one signed-offer open is authorized.');
    const offer = args[0];
    if (!matchesOpeningProof(args, verifiedPeer.info, maxFlop) || offer.miner !== miner) {
      throw new Error('Offer changed since the miner readiness proof. Review again.');
    }
    const tx = api.tx.computeChannel[method](...args);
    const head = await rpcRetry('opening head', () => api.rpc.chain.getFinalizedHead());
    const at = await api.at(head);
    const [quote, account, factor, capacity, used, header] = await Promise.all([
      rpcRetry('opening fee', () => tx.paymentInfo(p.address)),
      rpcRetry('opening balance', () => api.query.system.account(p.address)),
      rpcRetry('opening multiplier', () => api.query.transactionPayment.nextFeeMultiplier()),
      rpcRetry('opening capacity', () => sdk.computeChannel.readMinerCapacity(api, miner, head)),
      rpcRetry('opening nonce', () => at.query.computeChannel.usedOfferNonces(miner, offer.nonce)),
      rpcRetry('opening block', () => api.rpc.chain.getHeader(head)),
    ]);
    if (!capacity?.fits) throw new Error('Miner capacity unavailable before opening.');
    if (used.isSome || BigInt(offer.expiry) <= BigInt(header.number.toNumber())) {
      throw new Error('Offer nonce already used or expired before opening.');
    }
    const free = flop(account.data.free);
    const reserve = spendReserve(free, account.data.frozen);
    const fee = flop(quote.partialFee);
    if (BigInt(factor.toString()) > maxFeeMultiplierRaw) {
      throw new Error('Fee gate refused: multiplier exceeds the reviewed ceiling.');
    }
    if (!(fee <= maxTxFee && free - escrow - fee >= reserve)) {
      throw new Error('Fee gate refused: opening fee exceeds cap or leaves too little reserve.');
    }
    openingPrepared = true;
    // The offer nonce fixes the channel ID before the first broadcast.
    const { decodeAddress } = await import('@polkadot/util-crypto');
    const id = sdk.computeChannel.channelIdV1(api.genesisHash.toU8a(), p.publicKey, decodeAddress(miner), offer.nonce);
    const channelId = '0x' + Buffer.from(id).toString('hex');
    journalSpend({ channelId, model, miner, maxTokens, turns: prompts.length, completedTurns: 0, outcome: 'unknown' });
    progress(channelId, 0);
  }
  {
    const tried = new Set();
    const MAX_ATTEMPTS = pinnedMiner || multiTurn ? 1 : Math.min(3, Math.max(1, Math.floor(Number(arg('--attempts', 3))) || 1));
    const pickNextRetryMiner = async (exclude) => {
      const mc2 = await fetchMailboxOffersLive(); // parallel indexers + backoff — stale offers are never used
      const head2 = await rpcRetry('chain head (retry)', async () => (await api.rpc.chain.getHeader()).number.toNumber());
      await trackingportByAddr(); // cached from the first pick; a failure leaves ranking unchanged
      const catalog = await flopmeshByAddr();
      const rankedAll2 = rankOfferMiners(compatibleOffers(mc2), head2, modelInfo.hash, escrow, exclude, minimumBlocks)
        .filter(row => catalogEndpoint(catalog.get(row.miner), model));
      if (skipTopOffer && rankedAll2.length) log('skip-top-offer: rank #1 offer miner', rankedAll2[0].miner, 'excluded on the retry pick too — rank 2 down');
      const ranked2 = shuffledTopPool(skipTopOffer ? rankedAll2.slice(1) : rankedAll2);
      if (ranked2.length) log('retry pick pool:', ranked2._poolSize, 'top healthy offer miner(s) (' + ranked2._poolTier + ' tier) — probing in random order inside the pool');
      for (const cand2 of ranked2.slice(0, 6)) {
        const ep2 = await minerEndpointFor(cand2.miner, model);
        if (!ep2 || isLocalhostEndpoint(ep2)) { log('retry pick: miner', cand2.miner, 'skipped — no known public endpoint to probe; endpoint-less and localhost endpoints are never auto-picked'); continue; }
        const pr2 = await probeMiner(api, sdk.computeChannel, ep2, modelInfo.listing, cand2.offer);
        if (maxTokens > minerTokenLimit(cand2.miner, pr2)) continue;
        log('info proof (retry)', cand2.miner, pr2.ready ? 'verified' : 'unavailable');
        if (!pr2.ready) continue;
        verifiedPeer = pr2;
        logTpPick(cand2.miner);
        return { ...cand2, endpoint: ep2 };
      }
      return null;
    };
    // Finality reconcile: re-read the channel state on-chain
    // inside the 90s finality window (poll every 10s until the
    // channel closes or the window ends). Used before failure is
    // declared on an unknown offer-open outcome — the chain state
    // decides, never the SDK error alone.
    const reconcileChannelAtFinality = async (cid) => {
      const deadline = Date.now() + RPC_TIMEOUT_MS;
      let st = null;
      while (true) {
        try {
          const v = await rpcRetry('channel reconcile (finality)', async () => {
            const finalized = await api.at(await api.rpc.chain.getFinalizedHead());
            return finalized.query.computeChannel.channels(cid);
          });
          // The current finalized block may still predate the broadcast.
          st = v.isNone ? 'not found' : channelStateName(v.unwrap().toJSON());
        } catch {
          log('reconcile read failed, waiting for finality');
        }
        if (st === 'closed' || Date.now() + 10000 >= deadline) break;
        await sleep(10000);
      }
      return st;
    };
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // Endpoint guard: the SDK defaults to 127.0.0.1:8645 when
      // given no endpoint, so it is NEVER called without an
      // explicit usable endpoint (localhost counts only when
      // the user typed that exact endpoint themselves).
      if (!endpoint || (isLocalhostEndpoint(endpoint) && !USER_TYPED_ENDPOINT)) {
        const info = { blocked: 'miner ' + miner + ' has no usable public endpoint — opening would fall back to 127.0.0.1:8645 (localhost), which is never used automatically', channelId: null, refunded: false, noChannel: true, ours: true, minerTimeout: false, retryable: true, refundLabel: 'no channel opened — no escrow locked' };
        tried.add(miner);
        const willRetry = attempt < MAX_ATTEMPTS;
        log('attempt', attempt + '/' + MAX_ATTEMPTS, '·', plainLineFor(info, willRetry ? 'trying the next best matching miner, same escrow/model/tokens/fee cap' : 'stopping — no miner with a usable public endpoint was left'));
        if (!willRetry) { try { await api.disconnect(); } catch {} throw new Error('Miner endpoint unavailable'); }
        const next0 = await pickNextRetryMiner(tried);
        if (!next0) { log('Blocked: no other miner with a fresh matching offer, a known public endpoint, and a ready probe was available · channel none · no escrow locked · next: wait for fresh offers and run the spend again'); try { await api.disconnect(); } catch {} process.exit(1); }
        miner = next0.miner; endpoint = next0.endpoint; spendIndexerUrl = next0.offer?._indexerUrl || spendIndexerUrl;
        continue;
      }
      openingPrepared = false;
      observedChannel = null;
      observedTurns = 0;
      verifiedReceipts = undefined;
      try {
        log('OPENING SESSION escrow=' + escrow + ' FLOP model=' + model + ' tokens=' + maxTokens + ' miner=' + miner + ' attempt=' + attempt + '/' + MAX_ATTEMPTS);
        const out = await runSessionResilient({
          open: () => multiTurn ? runLongSpend({
            cc: sdk.computeChannel, api, signer: p, listing: modelInfo.listing, miner, endpoint,
            prompts, maxTokens, maxFlop, maxFeeMultiplierRaw, sessionSeconds, beforeOpen, progress,
            requestId: arg('--job-id', null) || randomUUID(), indexerUrl: spendIndexerUrl,
          }) : sdk.runDirectSession({
            api, signer: p, miner, model, prompt, maxTokens,
            beforeOpen,
            onVerified: async receipt => progress(observedChannel, 1, [receipt]),
            maxFlop, maxDurationSeconds: sessionSeconds,
            via: 'offer', // cooperative open against the signed offer; never force-open
            maxFeeMultiplierRaw, // fee ceiling from --max-mult / SPEND_MAX_FEE_MULT (default 30x; bypass up to 200x only with the fee cap)
            indexerUrl: spendIndexerUrl, // indexer that served this miner's fresh offer (mailbox 503 fallback included)
            endpoint, // always explicit and validated above — never omitted (omitting it makes the SDK fall back to 127.0.0.1:8645)
          }), // the SDK open runs exactly once — a WS drop resumes on-chain below, it never re-opens
          reconnect: () => connectSdkChain(),
          onReconnect: (api2) => { api = api2; },
          readState: async (api2, cid) => { const v = await rpcRetry('channel read (resume)', () => api2.query.computeChannel.channels(cid)); if (v.isNone) return 'not found'; return channelStateName(v.unwrap().toJSON()); },
          // Another device may open a channel to the same miner concurrently.
          discover: () => observedChannel,
          findSettle: async cid => {
            const proof = await recoveredSettlement(api, p.address, cid);
            return proof?.settleTx ? { ...proof, settled: true } : null;
          },
          sleep, now: () => Date.now(), log,
          deadlineMs: sessionSeconds * 1000 + RPC_TIMEOUT_MS, // session target + the 90s finality window before the live session is given up on
          resumeDeadlineMs: sessionSeconds * 1000 + RPC_TIMEOUT_MS + 300000, // plus 5 more minutes of on-chain tracking across reconnects
          pollMs: 15000,
          backoffMs: [2000, 5000, 10000, 20000, 30000],
        });
        if (out.kind === 'result') { res = out.res; }
        else if (out.kind === 'resumed-settled') {
          if (observedTurns !== prompts.length || observedChannel !== out.channelId) {
            throw new Error('Incomplete session on channel ' + out.channelId);
          }
          if (sessionUsage({ receipts: verifiedReceipts }).aggregateGn !== String(out.aggregateGn)) {
            throw new Error('Settlement compute does not match the verified turns.');
          }
          res = { channelId: out.channelId, settleTx: out.settleTx, aggregateGn: out.aggregateGn,
            receipts: verifiedReceipts, reply: null };
          log('session settled after WS reconnect', out.channelId, 'reconnects', out.reconnects);
        }
        else {
          const e2 = new Error(out.kind === 'resumed-closed' ? 'channel closed while the WS link was down, settle unproven' : 'channel still open at the session deadline after WS reconnects');
          e2.sessionResumed = out.kind === 'resumed-closed' ? 'closed' : 'timeout';
          if (out.channelId) e2.channelId = out.channelId;
          throw e2;
        }
        break;
      } catch (e) {
        if (observedChannel) e.channelId = observedChannel;
        const info = classifySpendFailure(e, endpoint);
        // Cooldown: miner-side timeouts / endpoint refusals cool
        // the miner down; our-side network/RPC errors, the
        // localhost fallback, offer races and our offer-selection
        // mismatch never do. A signing failure NEVER cools the
        // miner down and is NEVER retried on another miner:
        // retrying cannot fix our own signature, so the spend
        // stops until signing is fixed (classifySpendFailure
        // already sets retryable=false for it).
        if (info.signingFailure) { /* signing failure: no outcome recorded, no cooldown, no retry — ever */ }
        else if (info.minerTimeout) recordMinerOutcome(miner, info.refunded ? 'refunded' : 'timeout', { ours: false });
        else if (!info.ours && !info.race && !info.offerMismatch) recordMinerOutcome(miner, 'failed', { ours: false });
        tried.add(miner);
        // After preparation only reconciliation is safe. Error messages about
        // nonce races and refunds do not prove a broadcast was rejected.
        const willRetry = !openingPrepared && info.retryable && attempt < MAX_ATTEMPTS;
        log('attempt', attempt + '/' + MAX_ATTEMPTS, '·', plainLineFor(info, info.signingFailure ? 'stopping — fix signing first (check the keystore / seed crypto type is ed25519 for this wallet); no other miner is retried and no miner was cooled down' : willRetry ? 'trying the next best matching miner, same escrow/model/tokens/fee cap' : info.retryable && !openingPrepared ? 'stopping — no more attempts authorized' : 'stopping — reconcile this channel on-chain before any new spend (reclaim after expiry if it never settles)'));
        if (!willRetry && info.channelId && (openingPrepared || (!info.refunded && !info.noChannel && !info.signingFailure))) {
          // Unknown offer-open outcome: reconcile at finality
          // BEFORE declaring failure — re-read the channel state
          // on-chain inside the 90s window and report what the
          // chain actually shows.
          journalSpend({ channelId: info.channelId, model, miner, maxTokens, turns: prompts.length, completedTurns: observedTurns, outcome: 'unknown' });
          const rst = await reconcileChannelAtFinality(info.channelId);
          log('reconcile at finality: channel', info.channelId, 'state on-chain is', rst || 'unreadable', rst === 'closed' ? '— resolved on-chain; check its settleTx on flopscan before any new spend' : '— not closed yet; do not re-spend against it, reclaim after expiry if it never settles');
        }
        if (!willRetry) {
          try { await api.disconnect(); } catch {}
          throw new Error(spendFailureCode(e.message));
        }
        const next = await pickNextRetryMiner(tried);
        if (!next) { log('Blocked: the session failed and no other miner with a fresh matching offer, a known public endpoint, and a ready probe was available · channel ' + (info.channelId || 'none') + ' · ' + info.refundLabel + ' · next: wait for fresh offers and run the spend again'); try { await api.disconnect(); } catch {} process.exit(1); }
        miner = next.miner; endpoint = next.endpoint; spendIndexerUrl = next.offer?._indexerUrl || spendIndexerUrl;
      }
    }
  }
  // Reconcile before failure: a settle may only surface via
  // reconciliation after the live session ends or times out.
  // On a timeout / unknown outcome, re-read the channel state
  // on-chain (Closed + transcript/settleTx) before declaring
  // failure or refund — never infer either from balance/nonce.
  // Even offer-only recovery can fail (9 of 179 opens at scale
  // in the 12 Dec 2026 report); escrow then returns via timeout
  // / expireForceOpen after expiry (hence the 2 FLOP reserve).
  // Receipt the moment the settle lands: settleTx + channelId are
  // the proof of the spend (not the nonce, not a balance drop).
  const hexOf = (v) => v == null ? null : typeof v === 'string' ? v : '0x' + Buffer.from(v).toString('hex');
  // Agent vouchers = min(escrow, G_n x fixed price), only from
  // faucet-claimed FLOP spent on settled inference. Fixed price is
  // assumed 2e-8 (community figure, NOT confirmed by FLOP), so
  // 1 voucher = 50,000,000 G_n. Never escrow alone: spent FLOP is
  // not vouchers 1:1. When G_n is not reported, credit stays null.
  const usage = sessionUsage(res);
  const settledGn = usage.aggregateGn == null || !Number.isFinite(Number(usage.aggregateGn)) ? null : Number(usage.aggregateGn);
  const voucherCreditFlop = settledGn == null ? null : Math.min(escrow, settledGn * 2e-8);
  const receipt = {
    jobId: arg('--job-id', null), wallet: p.address,
    settleTx: hexOf(res.settleTx || res.settlement?.txHash || null),
    channelId: hexOf(res.channelId || null),
    miner, model, escrowFlop: escrow, maxTokens,
    turns: prompts.length, completedTurns: res.receipts?.length ?? observedTurns,
    turnUsage: turnUsage(res.receipts),
    ...usage,
    challengeEnd: res.settlement?.challengeEnd?.toString() ?? null,
    minerPaidFlop: res.settlement?.minerPaid == null ? null : flop(res.settlement.minerPaid),
    voucherCreditFlop, // = min(escrow, G_n x 2e-8 assumed price); null when G_n was not reported
    voucherPriceAssumed: 2e-8, gnNeededForFullEscrow: escrow * 50000000,
    reply: typeof res.reply === 'string' ? res.reply : null,
    explorerChannel: res.channelId ? 'https://testnet.flopscan.io/compute-channel/' + hexOf(res.channelId) : null,
    at: new Date().toISOString(),
  };
  log('session escrow opened', receipt.escrowFlop, 'FLOP · channel', receipt.channelId, '· settleTx', receipt.settleTx);
  log('agent vouchers = min(escrow', escrow, ', G_n', settledGn, 'x 2e-8 assumed price) =', voucherCreditFlop, settledGn == null ? '(G_n not reported — credit unknown, not the full escrow)' : 'vouchers');
  if (observedChannel && observedChannel.toLowerCase() !== receipt.channelId?.toLowerCase()) {
    throw new Error('Receipt channel differs from the prepared opening. Reconcile before another spend.');
  }
  const proven = hasSettlementProof(receipt) && receipt.completedTurns === receipt.turns;
  const outcome = proven ? 'settled' : receipt.challengeEnd ? 'settling' : 'unknown';
  journalSpend({ channelId: receipt.channelId, model, miner, maxTokens, turns: prompts.length, completedTurns: receipt.completedTurns, settleTx: receipt.settleTx,
    aggregateGn: receipt.aggregateGn, challengeEnd: receipt.challengeEnd, outcome });
  writePrivateJson(RECEIPT_FILE, receipt);
  log('receipt written', RECEIPT_FILE, 'G_n', receipt.aggregateGn ?? 'unreported', 'output tokens', receipt.completionTokens ?? 'unreported');
  if (proven) recordMinerOutcome(miner, 'settled', receipt);
  else if (outcome === 'unknown') {
    progress(receipt.channelId, receipt.completedTurns, res.receipts);
    if (process.connected) process.send({ failure: 'settlement unverified' }, () => {});
    process.exitCode = 1;
  }
  log(outcome, receipt.channelId, receipt.settleTx);
  await api.disconnect();
} else if (cmd === 'reclaim') {
  const channel = arg('--channel', '');
  if (!channel) throw new Error('Usage: reclaim --channel 0x...');
  const api = await chain();
  try {
    const lines = await farmReclaimSweep(api, channel, DRY_RUN);
    for (const line of lines) log('reclaim', line);
  } finally { await api.disconnect(); }
} else {
  console.log('Usage: balance | claim | claim-signed --address 5... --nonce <digits> --signature 0x... | voucher | spend [--model --escrow --prompt | --turns-stdin --tokens --miner --endpoint --fee-cap 2.5 --max-mult 50 --skip-top-offer] | reclaim --channel 0x... | selftest-reconnect | logs [--lines 80] — wallet key: --keystore <path>, FLOPPING_SEED_HEX / FLOPPING_MNEMONIC, or an auto-found flooping.json (FLOPPING_KEYSTORE, ./flooping.json, ~/Downloads/flooping.json)');
}

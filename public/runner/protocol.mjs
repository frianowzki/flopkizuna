// Protocol helpers shared by the dashboard and the downloaded Node runner.
export const MAX_OUTPUT_TOKENS = 40960;
export const MAX_SPEND_TURNS = 15;
export const AUTO_MULTIPLIER_LIMIT = 30;
export const vmKinds = ['status', 'claim', 'spend', 'reclaim'];
export const vmReports = ['voucher', 'logs', 'scan', 'models', 'reconcile', 'selftest-farmos', 'selftest-reconnect', 'claim-preview'];

export function vmHeartbeatFresh(lastSeenMs) {
  if (lastSeenMs == null) return false;
  const age = Date.now() - Number(lastSeenMs);
  return age >= -30000 && age < 90000;
}

// The VM alone holds its original signature and any receipt. Pin the
// resume to that file so losing it can never turn a resume into a new claim.
export function vmClaimTarget(vmNonce, browserNonce) {
  if (vmNonce) return { claimNonce: vmNonce, resumeOnly: true };
  return browserNonce ? { claimNonce: browserNonce } : {};
}

// These options change the meaning of a job. An older agent would ignore
// them, e.g. reclaim all due sessions instead of the one under review.
export function vmCommandError(kind, params, capabilities = {}, version) {
  if (!vmKinds.includes(kind) || !params || typeof params !== 'object' || Array.isArray(params)) {
    return 'Unknown VM command.';
  }
  const { kinds, reports, caps, targetedReclaim, resumeClaim, pinnedMiner } = capabilities;
  if (kinds && (!Array.isArray(kinds) || !kinds.includes(kind))) return 'This VM does not support ' + kind + '.';
  const update = 'Update the runner on this VM to use this command.';
  if (params.report !== undefined) {
    if (kind !== 'status' || !vmReports.includes(params.report)) return 'Unknown VM report.';
    if (!Array.isArray(reports) || !reports.includes(params.report)) return update;
  }
  if (kind === 'reclaim' && typeof params.sweep !== 'boolean') return 'Choose a channel or an explicit sweep.';
  if (params.channel != null || params.report === 'reconcile' || params.sweep === false) {
    const reclaim = kind === 'reclaim' && params.sweep === false;
    const lookup = kind === 'status' && ['scan', 'reconcile'].includes(params.report);
    if (!(reclaim || lookup) || typeof params.channel !== 'string' || !/^0x[0-9a-f]{64}$/i.test(params.channel)) {
      return 'Choose a valid channel ID.';
    }
    if (reclaim && !targetedReclaim) return update;
  }
  if (params.reclaimMethod != null || (kind === 'reclaim' && params.feeCap != null)) {
    if (kind !== 'reclaim' || !capabilities.reclaimLimits) return 'Update this VM to Runner 6 to review reclaim limits.';
    if (params.sweep ? params.reclaimMethod != null : !['timeout', 'expireForceOpen', 'finalize'].includes(params.reclaimMethod)) {
      return 'Review the current channel action.';
    }
    if (!Number.isFinite(params.feeCap) || params.feeCap <= 0 || params.feeCap > Math.min(2.5, caps?.feeCap ?? 2.5)) {
      return 'Reclaim fee cap exceeds this VM limit.';
    }
  }
  if (params.claimNonce != null) {
    if (kind !== 'claim' || typeof params.claimNonce !== 'string' || !/^\d{1,20}$/.test(params.claimNonce)) {
      return 'Choose a pending claim from this wallet.';
    }
    if (!resumeClaim) return update;
  }
  const vmNonce = capabilities.pendingClaimNonce;
  if (params.resumeOnly != null && (params.resumeOnly !== true || kind !== 'claim' || !params.claimNonce || !vmNonce)) {
    return 'Refresh the pending claim on this VM.';
  }
  if (vmNonce && ((kind === 'claim' && (!params.resumeOnly || params.claimNonce !== vmNonce)) || params.rounds != null)) {
    return 'Choose Resume claim in Runner to finish the pending claim on this VM first.';
  }
  if (params.resumeOnly && capabilities.pendingClaimRetryAt > Date.now()) {
    return 'Wait for the faucet retry time before resuming this claim.';
  }
  if (params.miner != null) {
    if (kind !== 'spend' || typeof params.miner !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{46,50}$/.test(params.miner)) {
      return 'Choose a valid miner address.';
    }
    if (!pinnedMiner) return update;
  }
  if (params.autoSpendId != null) return 'Auto Spend is disabled.';
  if (params.followUps !== undefined) {
    if (Array.isArray(params.followUps) && params.followUps.length >= MAX_SPEND_TURNS) return 'Choose up to ' + MAX_SPEND_TURNS + ' turns.';
    if (kind !== 'spend' || !Array.isArray(params.followUps) || !params.followUps.length) {
      return 'Only a multi-turn Spend can include follow-ups.';
    }
    const limit = Math.min(capabilities.maxSpendTurns ?? 1, caps?.turns ?? MAX_SPEND_TURNS);
    if (!Number.isSafeInteger(limit) || params.followUps.length >= limit) {
      const required = params.followUps.length + 1;
      return 'This VM supports ' + limit + ' turn(s). Use Runner 6 and set caps.turns to at least ' + required + '.';
    }
  }
  if (params.reserve != null) {
    if (kind !== 'spend' || !Number.isFinite(params.reserve) || params.reserve < 0) return 'Invalid balance reserve.';
    if (params.rounds == null && !capabilities.farmSettings) return 'Update this VM to Runner 6 for the preset reserve.';
  }
  if (params.rounds != null) {
    if ((params.followUps || params.maxTriesPerRound != null || params.reclaimSeconds != null) && !capabilities.farmSettings) {
      return 'Update this VM to Runner 6 to use these farm settings.';
    }
    if (params.maxTriesPerRound != null && (!Number.isSafeInteger(params.maxTriesPerRound) ||
        params.maxTriesPerRound < 1 || params.maxTriesPerRound > 3)) return 'Choose 1 to 3 attempts per round.';
    if (params.reclaimSeconds != null && (!Number.isSafeInteger(params.reclaimSeconds) ||
        params.reclaimSeconds < 60 || params.reclaimSeconds > 2147483)) return 'Invalid reclaim interval.';
    if (kind !== 'spend' || !Number.isSafeInteger(params.rounds) || params.rounds < 1 || params.rounds > 10 ||
        !Number.isSafeInteger(params.pauseSeconds) || params.pauseSeconds < 0 || params.pauseSeconds > 2147483 ||
        !Number.isFinite(params.reserve) || params.reserve < 0) return 'Invalid farm settings.';
    if (!capabilities.farmRounds) return update;
  }
  if (kind !== 'spend') return null;
  // Earlier VM agents reject the Auto ceiling even for a small Spend.
  if (params.maxMult === AUTO_MULTIPLIER_LIMIT && /^Flooping [1-3]$/.test(version)) {
    return 'Update this VM to Runner 4 for Auto fees (30×).';
  }
  if (typeof params.prompt !== 'string' || !params.prompt.trim()) return 'Add a prompt in Spend first.';
  if (typeof params.model !== 'string' || !params.model.trim()) return 'Choose a model in Spend first.';
  return vmSpendError(params, caps || {});
}

// PostgreSQL jsonb can reorder nested keys between the phone and the VM.
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
}

export function vmCanonical({ agentId, wallet, kind, paramsHash, nonce, expiresAt }) {
  return ['flooping-vm-job/v1', agentId, wallet, kind, paramsHash, nonce, expiresAt].join('|');
}

// Price a standard offer before a miner is selected. The runner checks the
// actual offer, including profiled offers, in beforeOpen just before signing.
export async function openingFeeEstimate(api, address) {
  const open = api.tx.computeChannel.openChannelWithOffer;
  const reference = open(...open.meta.args.map(() => null));
  const quote = await reference.paymentInfo(address || '0x' + '00'.repeat(32));
  const fee = Number(quote.partialFee.toString()) / 1e18;
  if (!Number.isFinite(fee) || fee < 0) throw new Error('Invalid opening fee quote.');
  return fee;
}

export function claimRetryMs(retryAfter, body, hasReceipt) {
  const delay = Number.isFinite(Number(retryAfter))
    ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  return Math.max(hasReceipt ? 15000 : 30000, delay || 0, Number(body?.retryAfterSeconds) * 1000 || 0);
}

// A faucet receipt can return HTTP 200 while it is still queued or already rejected.
export function claimOutcome(status, body, polling = false) {
  const result = String(body?.status || '').toLowerCase();
  if (status === 502 && (body?.reason === 'transfer_failed' || result === 'transfer_failed')) return 'rejected';
  // A failed receipt lookup or a gateway timeout cannot establish that
  // the original transfer failed. Keep the same receipt and signed nonce.
  if ((polling && status >= 400) || status === 408 || status === 429 || status >= 500) return 'retry';
  if (['failed', 'rejected', 'transfer_failed'].includes(result)) return 'rejected';
  if (status === 202 || ['pending', 'queued', 'processing'].includes(result) || body?.reason === 'already_queued') {
    return 'pending';
  }
  if (status === 200 || status === 201) {
    if (body?.error || body?.ok === false || body?.success === false) return polling ? 'retry' : 'rejected';
    if (['included', 'finalized', 'paid', 'granted', 'completed', 'success'].includes(result)) return 'accepted';
    if (polling || body?.receipt || body?.receiptId) return 'pending';
    if (body?.txHash || body?.tx_hash || body?.amount != null || result === 'accepted' ||
        body?.success === true || body?.ok === true) return 'accepted';
  }
  if (status >= 400 && status < 500) return 'rejected';
  return 'retry';
}

export function channelStateName(channel) {
  const state = channel?.state;
  const name = typeof state === 'string' ? state : Object.keys(state || {})[0] || channel?.stateName;
  return { pendingack: 'pendingAck', open: 'open', settling: 'settling', closed: 'closed' }[
    String(name).replace(/_/g, '').toLowerCase()
  ] || 'unknown';
}

function blockNumber(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function channelDeadline(channel) {
  const state = channelStateName(channel);
  const details = typeof channel?.state === 'object' ? Object.values(channel.state || {})[0] : null;
  if (state === 'pendingAck') return blockNumber(details?.ackDeadline ?? channel.ackDeadline);
  if (state === 'settling') return blockNumber(details?.challengeEnd ?? channel.challengeEnd);
  if (state !== 'open') return null;
  if (channel.deadline != null) return blockNumber(channel.deadline);
  const opened = blockNumber(details?.openedAt ?? channel.openedAt);
  const duration = blockNumber(channel.sla?.maxDuration ?? channel.maxDuration ?? details?.maxDuration);
  return opened != null && duration > 0 ? blockNumber(opened + duration) : null;
}

export function farmReclaimGuard(channel, head, feeFlop) {
  const state = channelStateName(channel);
  if (!channel || state === 'closed') return { guard: 'CLOSED' };
  const extrinsic = { pendingAck: 'expireForceOpen', open: 'timeout', settling: 'finalize' }[state];
  if (!extrinsic) return { guard: 'UNKNOWN_STATE' };
  const deadline = channelDeadline(channel);
  if (!deadline) return { guard: 'NO_DEADLINE' };
  if (blockNumber(head) == null || Number(head) <= deadline) return { guard: 'NOT_DUE', deadline };
  const escrow = channel.escrowFlop ?? (channel.escrow == null ? null : Number(channel.escrow) / 1e18);
  if (feeFlop != null && (Number(feeFlop) < 0 || !Number.isFinite(Number(feeFlop)) || escrow == null || !Number.isFinite(Number(escrow)))) {
    return { guard: 'NO_FEE_QUOTE', deadline };
  }
  if (feeFlop != null && Number(feeFlop) >= Number(escrow)) {
    return { guard: 'SKIP_NOT_WORTH_FEE', deadline };
  }
  return { guard: 'OK', deadline, extrinsic };
}

// Resolve the action again at review, queue and execution. A channel can
// move from Open to Settling between any two of those reads.
export async function reclaimQuote(api, wallet, channel, method, feeCap) {
  const header = await api.rpc.chain.getHeader();
  const at = await api.at(header.hash);
  const record = await at.query.computeChannel.channels(channel);
  if (record.isNone) throw new Error('Channel not found on chain.');
  const ch = record.unwrap().toJSON();
  if (ch.agent !== wallet) throw new Error('Channel does not belong to this wallet.');
  const head = header.number.toNumber();
  const plan = farmReclaimGuard(ch, head);
  if (plan.guard !== 'OK') throw new Error('Reclaim unavailable: ' + plan.guard);
  if (method && plan.extrinsic !== method) throw new Error('Channel action changed. Review again.');
  const tx = api.tx.computeChannel[plan.extrinsic](channel);
  const quote = await tx.paymentInfo(wallet);
  const fee = Number(quote.partialFee.toString()) / 1e18;
  const priced = farmReclaimGuard(ch, head, fee);
  if (priced.guard !== 'OK') throw new Error('Reclaim skipped: ' + priced.guard);
  if (!(fee <= feeCap)) throw new Error('Reclaim fee exceeds the reviewed cap.');
  return { tx, fee, method: plan.extrinsic, deadline: plan.deadline, head };
}

// Keep at least the runtime freeze and the configured gas reserve after opening.
export function spendBalanceReserve(free, frozen = 0, reserve = 2, minimum = 0) {
  return Math.max(frozen, free > 3 ? reserve : 0.02, minimum);
}

// Runner errors may contain provider responses or local paths. Forward a
// fixed category to Chat, never the raw exception or the prompt.
export function spendFailureCode(message) {
  const text = String(message || '');
  if (/1010|invalid transaction|signature|signing|keystore/i.test(text)) return 'signing';
  if (/fee gate|multiplier|fee cap/i.test(text)) return 'fee gate';
  if (/capacity/i.test(text)) return 'offer unavailable';
  if (/balance|reserve|frozen/i.test(text)) return 'balance';
  if (/output tokens|context|token limit|tokens per turn|output exceeds/i.test(text)) return 'token limit';
  if (/^escrow$|minEscrow|escrow.*minimum|escrow.*under|budget/i.test(text)) return 'escrow';
  if (/session seconds|duration|turn limit/i.test(text)) return 'duration or turns';
  if (/settle|journal|incomplete|receipt|challenge/i.test(text)) return 'settlement unverified';
  if (/probe|endpoint|not ready|miner readiness/i.test(text)) return 'miner readiness';
  if (/offer|model mismatch|miner price|live catalog/i.test(text)) return 'offer unavailable';
  if (/timed.out|timeout/i.test(text)) return 'timeout';
  if (/connection|websocket|rpc|disconnect|fetch failed/i.test(text)) return 'connection';
  return 'unknown';
}

export function spendAmountError(escrow, feeCap) {
  if (!Number.isFinite(escrow) || escrow <= 0 || escrow > 5) {
    return 'Enter a positive escrow of up to 5 FLOP.';
  }
  if (!Number.isFinite(feeCap) || feeCap <= 0 || feeCap > 2.5) {
    return 'Enter a positive fee cap of up to 2.5 FLOP.';
  }
  return null;
}

export function vmSpendError(params, caps = {}) {
  if (!params || typeof params !== 'object') return 'Missing spend settings.';
  if (params.preset === 'claim-only' || params.preset === 'claimonly') return 'Choose a spending preset to enable VM spends.';
  const amountError = spendAmountError(params.escrow, params.feeCap);
  if (amountError) return amountError;
  const limits = [
    ['escrow', Math.min(caps.escrowMax ?? 5, params.escrowMax ?? 5)],
    ['tokens', Math.min(MAX_OUTPUT_TOKENS, caps.tokens ?? MAX_OUTPUT_TOKENS)],
    ['feeCap', caps.feeCap ?? 2.5]
  ];
  for (const [field, max] of limits) {
    const value = params[field];
    if (!Number.isFinite(value) || value <= 0 || (field === 'tokens' && !Number.isInteger(value))) {
      return 'Invalid ' + field + '. Enter a positive ' + (field === 'tokens' ? 'whole number.' : 'amount.');
    }
    if (!(value <= max)) return field + ' exceeds the VM limit of ' + max + '.';
  }
  if (params.sessionTimeout != null && (!Number.isSafeInteger(params.sessionTimeout) || params.sessionTimeout <= 0)) {
    return 'Session timeout must be a positive number of seconds.';
  }
  if (params.prompt != null && typeof params.prompt !== 'string') return 'Expected a text prompt.';
  if (params.model != null && typeof params.model !== 'string') return 'Expected a model ID.';
  if (params.maxMult != null && ![AUTO_MULTIPLIER_LIMIT, 50, 200].includes(params.maxMult)) return 'Invalid fee multiplier ceiling.';
  if (params.followUps !== undefined && params.sessionTimeout != null && params.sessionTimeout > 3600) {
    return 'Multi-turn sessions support up to 3,600 seconds.';
  }
  for (const field of ['tokenMode', 'escrowMode', 'feeMode']) {
    if (params[field] != null && !['auto', 'manual'].includes(params[field])) return 'Invalid Spend mode.';
  }
  if (params.skipTopOffer != null && typeof params.skipTopOffer !== 'boolean') return 'Invalid offer preference.';
  if (params.prompt != null || params.followUps !== undefined) return conversationError(params.prompt, params.followUps);
  return null;
}

export function conversationError(prompt, followUps = []) {
  if (!Array.isArray(followUps) || followUps.length >= MAX_SPEND_TURNS) return 'Choose 1 to ' + MAX_SPEND_TURNS + ' turns.';
  const prompts = [prompt, ...followUps];
  if (prompts.some(text => typeof text !== 'string' || !text.trim() || text.includes('\0'))) {
    return 'Enter a text prompt for each turn.';
  }
  const encoder = new TextEncoder();
  if (prompts.reduce((sum, text) => sum + encoder.encode(text).length, 0) > 120000) {
    return 'Shorten the prompts to 120,000 bytes in total for the VM runner.';
  }
  return null;
}

// Approximation for drafts without a gateway token count. The model's
// context window includes the input. Offer maxTurns counts separate turns.
export function promptTokenEstimate(prompt) {
  return Math.ceil(new TextEncoder().encode(prompt || '').length / 4);
}

export function spendTokenLimit(model, inputTokens = 0, miner, vmLimit, turns = 1, otherLimits = []) {
  let limit = MAX_OUTPUT_TOKENS;
  let hasContext = false;
  function apply(value, context = false) {
    const cap = Number(value);
    if (Number.isSafeInteger(cap) && cap > 0) {
      if (context) hasContext = true;
      limit = Math.min(limit, context ? Math.max(0, Math.floor((cap - inputTokens) / turns)) : cap);
    }
  }
  apply(vmLimit);
  for (const listing of [model, miner, ...otherLimits]) {
    if (!listing) continue;
    const profile = listing['x-flop']?.serving_profile ?? listing.serving_profile ?? listing.servingProfile;
    apply(profile?.max_output_tokens);
    apply(profile?.max_model_len, true);
    apply(listing.top_provider?.max_completion_tokens);
    apply(listing.top_provider?.context_length, true);
    apply(listing.max_output_tokens ?? listing.maxOutputTokens);
    apply(listing.context_length ?? listing.max_model_len ?? listing.maxModelLen, true);
  }
  if (!hasContext && turns > 1) apply(MAX_OUTPUT_TOKENS, true);
  return limit;
}

// Every follow-up includes all earlier messages. Reserve room for every
// answer at its full limit, plus chat-template framing on multi-turn jobs.
export function conversationTokenLimit(model, prompts, miner, vmLimit, ...otherLimits) {
  const count = prompts.length;
  const input = prompts.reduce((sum, text) => sum + promptTokenEstimate(text), 0);
  return spendTokenLimit(model, input + (count > 1 ? 32 * count : 0), miner, vmLimit, count, otherLimits);
}

// Each turn is acknowledged by the SDK before its answer joins the next
// request. Only verified receipt metrics and channel IDs go back to the UI.
export async function runConversation(session, { prompts, model, maxTokens, version, requestId, decode, progress }) {
  const messages = [];
  const receipts = [];
  let channelId;
  for (const prompt of prompts) {
    messages.push({ role: 'user', content: prompt });
    const envelope = { version, model, messages: messages.slice(), max_tokens: maxTokens };
    const turn = await session.turn(envelope, { requestId: requestId + ':' + (receipts.length + 1) });
    if (channelId && channelId !== turn.channelId) throw new Error('Unexpected channel rollover.');
    channelId = turn.channelId;
    receipts.push(turn.receipt);
    progress(channelId, receipts.length, receipts);
    if (receipts.length < prompts.length) {
      const content = decode(turn.receipt, envelope);
      if (typeof content !== 'string' || !content.trim()) throw new Error('The miner returned no text for the next turn.');
      messages.push({ role: 'assistant', content });
    }
  }
  return { channelId, receipts };
}

// Deployment order is agent, block rewards, inference. Asset IDs can change
// between campaigns. Read the instruments and their balances at one block.
export async function campaignVouchers(at, address, includeSupply = false) {
  const campaign = (await at.query.campaign.campaign()).toJSON();
  const ids = campaign?.active?.deployment?.instruments;
  const names = ['Agent vouchers', 'Block reward vouchers', 'Inference vouchers'];
  if (!Array.isArray(ids) || ids.length !== names.length || new Set(ids).size !== ids.length ||
      !ids.every(id => /^0x[0-9a-f]{64}$/i.test(id))) throw new Error('No supported campaign at this block.');
  const reads = address ? ids.map(id => [at.query.assets.account, [id, address]]) : [];
  if (includeSupply) reads.push(...ids.map(id => [at.query.assets.asset, id]));
  const data = await at.queryMulti(reads);
  return ids.map((id, index) => {
    const account = address ? data[index] : null;
    const asset = includeSupply ? data[(address ? ids.length : 0) + index] : null;
    if (includeSupply && !asset?.isSome) throw new Error('Campaign supply unavailable.');
    return {
      id, name: names[index],
      balance: address ? (account.isSome ? BigInt(account.unwrap().balance.toString()) : 0n) : null,
      supply: includeSupply ? BigInt(asset.unwrap().supply.toString()) : null,
    };
  });
}

export async function registryListings(api) {
  const entries = await api.query.modelRegistry.models.entries();
  const listings = [];
  for (const [key, option] of entries) {
    if (!option.isSome) continue;
    const model = option.unwrap();
    if (model.status.toString() !== 'Verified') continue;
    listings.push({
      id: model.modelName.toUtf8().toLowerCase(),
      'x-flop': { model_hash: key.args[0].toHex() },
    });
  }
  return listings;
}

// Keep the displayed pool to spot terms the SDK can decode. The SDK verifies
// the signature and unused nonce against a finalized head before opening.
function unsignedOfferField(value, bits) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return false;
  if (typeof value !== 'number' && typeof value !== 'string') return false;
  return /^\d{1,39}$/.test(value) && BigInt(value) < (1n << bits);
}

export function eligibleMailboxOffer(row) {
  const facts = row?.onChainFacts;
  if (facts?.active === false || facts?.blacklisted === true) return null;
  const offer = row?.offer;
  const hash = /^0x[0-9a-f]{64}$/i;
  if (!offer || offer.forward || (offer.feeProfile !== undefined && offer.feeProfile !== 1) ||
      !/^5[1-9A-HJ-NP-Za-km-z]{47}$/.test(offer.miner) ||
      !hash.test(offer.modelHash) || !hash.test(offer.enclaveKey) ||
      !/^0x[0-9a-f]{128}$/i.test(row.minerSignature)) return null;
  if (!Number.isInteger(offer.precision) || offer.precision < 0 || offer.precision > 5) return null;
  const limits = [offer.maxTurns, offer.reattestEvery, offer.capacityHint];
  if (!limits.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff) || !offer.maxTurns) return null;
  if (!unsignedOfferField(offer.nonce, 64n) || !unsignedOfferField(offer.minEscrow, 128n) ||
      !unsignedOfferField(offer.expiry, 32n) || !unsignedOfferField(offer.maxDuration, 32n) ||
      !Number(offer.maxDuration) || !Number(offer.expiry)) return null;
  return offer;
}

// Signed session offers are published to several indexers that all serve
// the same row shape ({ offer, minerSignature }). The official mailbox
// reader intermittently answers 503 "Reader capacity exhausted" under
// load (seen 2026-12-22), so offer discovery must never depend on it
// alone: fetch every indexer in parallel and use whichever answers.
// flopmesh sends CORS *, so the browser can read it; tensormesh/scfx
// are runner-only (no CORS / flaky) and their failure is tolerated.
// The mailbox is paginated (its newest 100 span under a minute); the
// community indexers return their whole current set in one page.
export const OFFER_INDEXERS = [
  { name: 'mailbox', url: 'https://mailbox.testnet.flop.network', pages: 4 },
  { name: 'flopmesh', url: 'https://flopmesh.com', pages: 1 },
  { name: 'tensormesh', url: 'https://edge-01.f.tensormesh.app', pages: 1 },
  { name: 'scfx', url: 'https://scfxnodes.com', pages: 1 },
];

// Backoff between offer-indexer retries: exponential 1s/2s/4s/8s,
// capped at 10s, and never shorter than a server retry-after
// (itself capped at 30s so a bogus header cannot stall a spend).
export function offerRetryDelayMs(attempt, retryAfterMs) {
  const backoff = Math.min(10000, 1000 * 2 ** Math.max(0, attempt | 0));
  const asked = Number(retryAfterMs) > 0 ? Math.min(30000, Number(retryAfterMs)) : 0;
  return Math.max(backoff, asked);
}

function retryAfterMsOf(response) {
  try {
    const raw = response?.headers?.get?.('retry-after');
    if (raw == null) return 0;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const at = Date.parse(raw);
    return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
  } catch { return 0; }
}

// Fetch signed offers from all indexers in parallel. fetchPage(url,
// indexer) must resolve to a Response-like { ok, status, headers,
// json() } and apply its own timeout. One indexer failing (503,
// timeout, empty reply) never fails the whole fetch: rows already
// read from it are kept, the failure is reported in sources, and
// callers fall back to whichever indexers answered. options.skip is
// a Set of indexer names in retry-after cooldown. Returns entries
// tagged with their source so the SDK open can use the indexerUrl
// that actually served the chosen miner's offer.
export async function fetchOfferIndexers(fetchPage, options = {}) {
  const indexers = options.indexers || OFFER_INDEXERS;
  const pageSize = options.pageSize || 100;
  const skip = options.skip || new Set();
  const readSource = async (indexer) => {
    const entries = [];
    let total = null;
    if (skip.has(indexer.name)) {
      return { name: indexer.name, url: indexer.url, ok: false, skipped: true, entries, total, error: 'retry-after cooldown', status: null, retryAfterMs: 0 };
    }
    try {
      for (let pg = 0; pg < (indexer.pages || 1); pg++) {
        const url = indexer.url + '/api/session-offers?limit=' + pageSize +
          (pg ? '&offset=' + pg * pageSize : '');
        const response = await fetchPage(url, indexer);
        if (!response.ok) {
          const error = new Error(indexer.name + ' HTTP ' + response.status);
          error.status = response.status;
          error.retryAfterMs = retryAfterMsOf(response);
          throw error;
        }
        const body = await response.json();
        const rows = Array.isArray(body?.data) ? body.data : [];
        if (body?.pagination?.total != null) total = Number(body.pagination.total);
        for (const row of rows) entries.push({ row, source: indexer.name, indexerUrl: indexer.url });
        const hasMore = body?.pagination ? !!body.pagination.hasMore : rows.length >= pageSize;
        if (!hasMore || rows.length < pageSize) break;
      }
      return { name: indexer.name, url: indexer.url, ok: true, entries, total, error: '', status: 200, retryAfterMs: 0 };
    } catch (error) {
      // Rows from earlier pages of this indexer stay usable; only a
      // source that produced nothing counts as failed.
      return {
        name: indexer.name, url: indexer.url, ok: entries.length > 0, entries, total,
        error: error?.message || String(error), status: error?.status ?? null,
        retryAfterMs: error?.retryAfterMs || 0,
      };
    }
  };
  const sources = await Promise.all(indexers.map(readSource));
  const entries = sources.flatMap((source) => source.entries);
  const mailbox = sources.find((source) => source.name === 'mailbox');
  return {
    entries,
    sources,
    total: mailbox?.total ?? (entries.length || null),
    okSources: sources.filter((source) => source.ok).map((source) => source.name),
    retryAfterMs: Math.max(0, ...sources.map((source) => source.retryAfterMs || 0)),
  };
}

export function offerMatchesModel(offer, model) {
  const metadata = model?.['x-flop'];
  return typeof metadata?.model_hash === 'string' && typeof offer?.modelHash === 'string' &&
    offer.modelHash.toLowerCase() === metadata.model_hash.toLowerCase() &&
    (metadata.precision == null || Number(metadata.precision) === offer.precision);
}

export function currentMinerCatalog(data, now = Date.now()) {
  if (data?.network && data.network !== 'flop-testnet') throw new Error('Unexpected miner network');
  if (data?.updatedAt != null) {
    const age = now - Date.parse(data.updatedAt);
    if (!(age >= -60000 && age < 180000)) throw new Error('Catalog expired');
  }
  const rows = Array.isArray(data) ? data : (data?.miners ?? data?.data);
  if (!Array.isArray(rows)) throw new Error('Invalid miner catalog');
  return rows.filter(row => row && row.ready !== false && !row.gasPaused && row.capacity_fits !== false);
}

// A listing can supply an endpoint only for the miner and model it names.
export function catalogEndpoint(entry, model) {
  const endpoint = entry?.endpoint || entry?.url || entry?.endpointUrl;
  const name = entry?.model || entry?.modelId;
  if (!endpoint || (model && name && model !== name)) return '';
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash || ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(url.hostname)) return '';
    return url.origin;
  } catch {
    return '';
  }
}

// Compare the exact SCALE call fields handed to beforeOpen with the
// verified SDK peer, including the measured root and decoding policy.
export function matchesOpeningProof(args, info, escrow) {
  const offer = args[0];
  const same = (a, b) => a?.length === 32 && b?.length === 32 && a.every((v, i) => v === b[i]);
  return info?.isReady === true && !!offer?.miner && offer.miner === info.minerAddress &&
    same(offer.enclave_key, info.enclaveKey) && same(offer.model_hash, info.modelHash) &&
    offer.precision === info.precision && same(args[2], info.measuredRoot) &&
    same(args[3], info.decodePolicyHash) && args[5] === escrow && offer.nonce != null;
}

export function autoFeeAdvice(mult) {
  if (!Number.isFinite(mult) || mult < 0) return 'Waiting for a live multiplier';
  if (mult > AUTO_MULTIPLIER_LIMIT) return 'Wait for fees to fall to 30× or less';
  return 'Suggested escrow ≥ ' + (mult < 20 ? '0.5' : '1.5') + ' FLOP';
}

// Flopinowzki ranks proven miners by average settled compute, discounted
// for failed sessions. Older wallet records have no compute observations.
export function minerComputeScore(stats) {
  if (!stats?.gnN || !stats.gnSum) return 0;
  const successes = stats.settles || 0;
  const rate = (successes + 1) / (successes + (stats.fails || 0) + 2);
  return stats.gnSum / stats.gnN * rate;
}

// Signed offers express maxDuration in blocks. The SDK accepts seconds.
export function sessionBlocks(seconds, blockTimeMs) {
  const ms = Number(blockTimeMs);
  if (!Number.isSafeInteger(ms) || ms <= 0 || !Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new Error('Invalid session duration or block time.');
  }
  return Math.ceil(seconds * 1000 / ms);
}

// G_n and token counts measure different things. Only report quantities the miner or chain supplied.
export function sessionUsage(result) {
  const receipts = result.receipts || [];
  function total(field) {
    if (!receipts.length || receipts.some(row => row[field] == null)) return null;
    return receipts.reduce((sum, row) => sum + BigInt(row[field]), 0n).toString();
  }
  const gn = result.settlement?.aggregateGn ?? result.aggregateGn;
  return {
    aggregateGn: gn == null ? total('gN') : String(gn),
    promptTokens: total('promptTokens'),
    completionTokens: total('completionTokens'),
  };
}

export function spendEfficiency(gn, escrow) {
  if (gn == null || gn === '' || !Number.isFinite(Number(gn)) || Number(gn) < 0 ||
      !Number.isFinite(Number(escrow)) || !(Number(escrow) > 0)) return null;
  return Number(gn) / Number(escrow);
}

// A cooperative close can take several blocks. Locate the first Closed
// block and verify the exact event and extrinsic before reporting success.
export async function finalizedSettlement(api, channelId, start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return null;
  let low = start;
  let high = end;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    const at = await api.at(await api.rpc.chain.getBlockHash(mid));
    const channel = await at.query.computeChannel.channels(channelId);
    if (channel.isSome && channel.unwrap().state.isClosed) high = mid;
    else low = mid;
  }
  const hash = await api.rpc.chain.getBlockHash(high);
  const at = await api.at(hash);
  const events = await at.query.system.events();
  const settled = events.find(({ event, phase }) => phase.isApplyExtrinsic &&
    event.section === 'computeChannel' && event.method === 'Settled' && event.data[0].toHex().toLowerCase() === channelId.toLowerCase());
  if (!settled) return null;
  const block = await api.rpc.chain.getBlock(hash);
  const tx = block.block.extrinsics[settled.phase.asApplyExtrinsic.toNumber()];
  const settleTx = tx?.hash.toHex();
  if (!hasSettlementProof({ channelId, settleTx })) return null;
  return { settleTx, aggregateGn: settled.event.data[3].toString() };
}

export function hasSettlementProof(receipt) {
  const hash = /^0x[0-9a-f]{64}$/i;
  if (!receipt) return false;
  for (const entry of [receipt, receipt.settlement]) {
    if (!entry) continue;
    if (entry.pending || entry.failed || entry.refunded || entry.challenged || entry.unsettled ||
        entry.challengeEnd || entry.challenge_end) return false;
    for (const status of [entry.status, entry.outcome]) {
      if (status != null && !['settled', 'done', 'finalized'].includes(String(status).toLowerCase())) return false;
    }
  }
  return hash.test(receipt.channelId || receipt.channel_id) && hash.test(receipt.settleTx || receipt.settle_tx);
}

import { conversationError, vmReports } from './runner/protocol.mjs';

// flooping-ai accepts the last 12 messages and reads 4,000 UTF-16 units from each.
// Keep a draft as one bubble locally and send all of its parts in one request.
const maxMessages = 12;
const maxContent = 4000;

// Parse data for a signed VM job. Never evaluate a command or pass argv to the VM.
// The sticky match must consume every option, including any trailing text.
function runnerOptions(text) {
  const option = /[ \t]+--([a-z][a-z-]*)(?:(?:[ \t]+|=)(?:'([^']*(?:'\\''[^']*)*)'|"([^"\r\n]*)"|((?!--)[\w./:-]+)))?/gy;
  const switches = ['dry-run', 'resume', 'resume-only', 'prompt-stdin', 'turns-stdin', 'skip-top-offer', 'include-top-offer'];
  const options = new Map();
  while (option.lastIndex < text.length) {
    const match = option.exec(text);
    if (!match || options.has(match[1])) return null;
    const [, name, single, double, plain] = match;
    const value = single?.replaceAll("'\\''", "'") ?? double ?? plain;
    if (switches.includes(name) ? value !== undefined : !value?.trim()) return null;
    options.set(name, value ?? true);
  }
  // Only the dashboard's standard paths are aliases for the linked VM's settings.
  if (options.has('keystore')) {
    if (!/^(?:\.\/)?flooping\.json$/.test(options.get('keystore'))) return null;
    options.delete('keystore');
  }
  return options;
}

function runnerSpend(options, stdin) {
  const job = { kind: 'spend' };
  const fromPrompt = options.has('prompt-stdin');
  const fromTurns = options.has('turns-stdin');
  if (stdin === undefined ? fromPrompt || fromTurns : fromPrompt === fromTurns) return null;
  const numbers = {
    escrow: 'escrow', tokens: 'tokens', 'fee-cap': 'feeCap',
    'max-mult': 'maxMult', 'session-seconds': 'sessionTimeout',
  };
  for (const [name, value] of options) {
    if (Object.hasOwn(numbers, name)) {
      const decimal = name === 'escrow' || name === 'fee-cap';
      if (!(decimal ? /^\d+(?:\.\d+)?$/ : /^\d+$/).test(value) || !Number.isFinite(Number(value))) return null;
      job[numbers[name]] = Number(value);
    } else if (name === 'model' && /^[\w./:-]+$/.test(value)) job.model = value;
    else if (name === 'miner' && /^5[1-9A-HJ-NP-Za-km-z]{47}$/.test(value)) job.miner = value;
    else if (name === 'endpoint' && /^https:\/\/[\w.:/-]+$/.test(value)) job.endpoint = value;
    else if (name === 'skip-top-offer' || name === 'include-top-offer') {
      if (job.skipTopOffer !== undefined) return null;
      job.skipTopOffer = name === 'skip-top-offer';
    } else if (name === 'prompt' && stdin === undefined) job.prompt = value;
    else if (name === 'prompt-stdin' && stdin !== undefined) job.prompt = stdin;
    else if (name === 'turns-stdin' && stdin !== undefined) {
      let turns;
      try { turns = JSON.parse(stdin); } catch { return null; }
      if (!Array.isArray(turns) || turns.length < 2) return null;
      [job.prompt, ...job.followUps] = turns;
    } else return null;
  }
  if (job.prompt !== undefined && conversationError(job.prompt, job.followUps)) return null;
  if ((job.endpoint && !job.miner) || (job.miner && job.skipTopOffer)) return null;
  // A new prompt or an explicit offer preference selects automatic routing
  // unless the command pins a miner. Bare Spend reuses the current draft.
  if (!job.miner && (job.prompt !== undefined || job.skipTopOffer !== undefined)) job.miner = '';
  return job;
}

function runnerCommand(text) {
  // Spend's Copy command wraps the prompt in exactly this literal printf form.
  // Extract its quoted text only. No other pipe or shell syntax is supported.
  const copied = text.match(/^printf '%s' '([^']*(?:'\\''[^']*)*)' \| node flooping-runner\.mjs (spend .+)$/);
  const line = copied ? copied[2] : text.replace(/^(?:\$[ \t]+)?node[ \t]+(?:--[ \t]+)?/i, '')
    .replace(/^(?:\.\/)?flooping-runner\.mjs[ \t]+/i, '');
  const request = line.replace(/^--/, '').replace(/^resume[ \t]+claim\b/i, 'resume-claim');
  const operation = request.match(/^[a-z][a-z-]*/i)?.[0].toLowerCase();
  if (!operation) return null;
  const rest = request.slice(operation.length).replace(/^[ \t]+(0x[\da-f]{64})$/i, ' --channel $1');
  const options = runnerOptions(rest);
  if (!options) return null;
  const only = (...names) => [...options.keys()].every(name => names.includes(name));

  if (operation === 'spend') return runnerSpend(options, copied?.[1].replaceAll("'\\''", "'"));
  if (operation === 'farm' && only('rounds', 'config')) {
    if (options.has('config') && !/^(?:\.\/)?flooping-farm\.json$/.test(options.get('config'))) return null;
    const rounds = options.get('rounds') ?? '1';
    return /^(?:[1-9]|10)$/.test(rounds) ? { kind: 'spend', rounds: Number(rounds) } : null;
  }
  if (['claim', 'claim-once', 'resume-claim', 'claim-signed'].includes(operation)) {
    const resume = operation === 'resume-claim' || operation === 'claim-signed';
    if (!resume && only('dry-run') && options.has('dry-run')) return { kind: 'status', report: 'claim-preview' };
    if (!only('resume', 'resume-only', 'resume-nonce')) return null;
    const job = { kind: 'claim' };
    if (resume || options.size) job.resume = true;
    if (options.has('resume-only')) job.vmOnly = true;
    if (options.has('resume-nonce')) {
      const nonce = options.get('resume-nonce');
      if (!/^\d{1,20}$/.test(nonce)) return null;
      job.resumeNonce = nonce;
    }
    return job;
  }
  if (['scan', 'reconcile', 'reclaim', 'reclaim-once'].includes(operation) && only('channel')) {
    const channel = options.get('channel')?.toLowerCase();
    if (channel && !/^0x[\da-f]{64}$/.test(channel)) return null;
    if (!channel && (operation === 'reconcile' || operation === 'reclaim')) return null;
    const job = operation.startsWith('reclaim') ? { kind: 'reclaim' } : { kind: 'status', report: operation };
    if (channel) job.channel = channel;
    return job;
  }
  if (options.size) return null;
  if (operation === 'balance' || operation === 'status') return { kind: 'status' };
  return vmReports.includes(operation) ? { kind: 'status', report: operation } : null;
}

// Keep invalid command lines local too, even when a provider is connected.
export function parseChatInput(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (/--(?:signature|seed|mnemonic|private-key|password|api-key|agent-token|receipt)\b/i.test(text) ||
      /(?:FLOPPING|FLOOPING|FLOP)_(?:SEED_HEX|MNEMONIC|KEYSTORE_PASSWORD|AGENT_TOKEN|API_KEY)\s*=|\bfpat_[a-f0-9]{48}\b/i.test(text)) {
    return { error: 'Remove signing details. Use node --resume-claim for a pending claim.' };
  }
  const explicit = /^(?:\$[ \t]+)?(?:node(?:\s|$)|printf\s|(?:\.\/)?flooping-runner\.mjs\b|--[a-z])/i.test(text);
  const withOptions = /^(?:balance|claim(?:-once|-signed)?|resume-claim|voucher|status|logs|models|scan|reconcile|reclaim(?:-once)?|spend|farm)\s+--/i.test(text);
  if (!explicit && !withOptions) return { command: chatShortcut(text) };
  const command = runnerCommand(text);
  if (!command) return { error: 'Use one supported Runner command. Open Commands for examples.' };
  return { command, direct: true };
}

export function chatCommand(text) {
  return parseChatInput(text).command ?? null;
}

// Match the whole message so a question or a quoted example stays in chat.
function chatShortcut(text) {
  if (!text || text.length > 200) return null;
  const request = text.toLowerCase().replace(/[,!]+|\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey|brok?|gan|tolong|please|bantu|coba|bisa|run|jalankan|jalanin|vm|runner|agent) )+/, '')
    .replace(/(?: (?:dong|ya|sekarang|please|brok?|now|di vm|on my vm))+$/, '')
    .replace(/^(?:\/|--)/, '');
  if (/^(?:claim|claim-once) --dry-run$/.test(request)) return { kind: 'status', report: 'claim-preview' };
  if (request === 'selftest-farmos' || request === 'selftest-reconnect') return { kind: 'status', report: request };
  if (request === 'claim-once') return { kind: 'claim' };
  if (/^(?:claim|klaim|refill)(?: (?:refill|faucet|flop|testnet|saldo|gue|gw|saya|my|the))*$/.test(request)) {
    return { kind: 'claim' };
  }
  if (/^(?:claim-signed|resume claim|resume-claim|lanjutkan klaim)$/.test(request)) {
    return { kind: 'claim', resume: true };
  }
  if (/^(?:spend|plan a spend|spend draft|spend my draft|pakai draft spend|gunakan draft spend)$/.test(request)) {
    return { kind: 'spend' };
  }
  const farm = request.match(/^farm(?: (?:--rounds )?([1-9]|10)(?: rounds?| putaran)?)?$/);
  if (farm) return { kind: 'spend', rounds: Number(farm[1] || 1) };
  if (/^(?:reclaim(?:-once)?|reclaim sweep|sweep|reclaim all)$/.test(request)) return { kind: 'reclaim' };
  const targeted = request.match(/^(reclaim(?:-once)?|reconcile|scan) (?:(?:--)?channel )?(0x[0-9a-f]{64})$/);
  if (targeted) {
    const [, operation, channel] = targeted;
    return operation.startsWith('reclaim') ? { kind: 'reclaim', channel } : { kind: 'status', report: operation, channel };
  }
  const report = request.replace(/^(?:(?:cek|check|lihat|tampilkan|show|my|the) )+/, '')
    .replace(/ (?:gw|gue|saya|flop)$/, '');
  if (/^(?:balance|saldo|status|status vm|vm status)$/.test(report)) return { kind: 'status' };
  if (/^(?:scan(?: my)?(?: sesi| sessions?| channels?)?|sesi|sessions)$/.test(report)) return { kind: 'status', report: 'scan' };
  if (/^(?:(?:list|daftar) )?models?$/.test(report)) return { kind: 'status', report: 'models' };
  if (/^vouchers?$/.test(report)) return { kind: 'status', report: 'voucher' };
  if (/^(?:(?:vm|runner|agent) )?logs?(?: vm)?$/.test(report)) return { kind: 'status', report: 'logs' };
  return null;
}

// A fresh connection supports per-request models and native reasoning.
// Only the existing Supabase registration can survive closing the tab.
export async function sessionProvider({ apiKey, provider, baseUrl }, models) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const params = { name: 'AES-GCM', iv: crypto.getRandomValues(new Uint8Array(12)) };
  const encrypted = await crypto.subtle.encrypt(params, key, new TextEncoder().encode(apiKey));
  return {
    provider, models,
    async credentials() {
      const clear = await crypto.subtle.decrypt(params, key, encrypted);
      return { provider, baseUrl, apiKey: new TextDecoder().decode(clear) };
    },
  };
}

function parts(role, text) {
  const messages = [];
  let start = 0;
  while (start < text.length && messages.length < maxMessages) {
    let end = start + maxContent;
    if (end < text.length) {
      // Prefer a complete line or word near the limit. Preserve the separator.
      const line = text.lastIndexOf('\n', end - 1);
      const boundary = line > end - 500 ? line : text.lastIndexOf(' ', end - 1);
      const remainingCapacity = (maxMessages - messages.length - 1) * maxContent;
      if (boundary > end - 500 && text.length - boundary - 1 <= remainingCapacity) {
        end = boundary + 1;
      }
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--;
    }
    messages.push({ role, content: text.slice(start, end) });
    start = end;
  }
  return start < text.length ? null : messages;
}

export function agentMessages(history, draft) {
  const messages = parts('user', draft);
  if (!messages) return null;
  // Keep only complete earlier exchanges. Never drop the beginning of a prompt.
  for (let i = history.length - 1; i > 0 && messages.length + 2 <= maxMessages; i -= 2) {
    if (history[i].role !== 'assistant' || history[i - 1].role !== 'user') break;
    const user = parts('user', history[i - 1].content);
    const reply = parts('assistant', history[i].content);
    if (!user || !reply || messages.length + user.length + reply.length > maxMessages) break;
    messages.unshift(...user, ...reply);
  }
  return messages;
}

// Retain the Flopinowzki escrow and timing values. Output targets are
// editable and bounded by the model, miner and selected VM.
export const farmPresets = {
  conservative: {
    label: 'Conservative', escrow: 1, escrowMax: 2, tokens: 1024,
    sessionTimeout: 900, pauseSeconds: 60, maxTriesPerRound: 2, reclaimSeconds: 300,
  },
  balanced: {
    label: 'Balanced', escrow: 10, escrowMax: 80, tokens: 4096,
    sessionTimeout: 1200, pauseSeconds: 30, maxTriesPerRound: 3, reclaimSeconds: 300,
  },
  aggressive: {
    label: 'Aggressive', escrow: 40, escrowMax: 120, tokens: 8192,
    sessionTimeout: 1200, pauseSeconds: 20, maxTriesPerRound: 2, reclaimSeconds: 300,
  },
  tiny: {
    label: 'Tiny', escrow: 3, escrowMax: 6, tokens: 1024,
    sessionTimeout: 900, pauseSeconds: 60, maxTriesPerRound: 2, reclaimSeconds: 300,
  },
  'gn-max': {
    label: 'Gₙ Max', escrow: 10, escrowMax: 20, tokens: 40960, reserve: 15,
    sessionTimeout: 1800, pauseSeconds: 30, maxTriesPerRound: 3, reclaimSeconds: 300,
  },
  'claim-only': {
    label: 'Claim only', escrow: 1, escrowMax: 1, tokens: 256,
    sessionTimeout: 600, pauseSeconds: 120, maxTriesPerRound: 1, reclaimSeconds: 300,
  },
};

export function farmPreset(name) {
  if (name === 'claimonly') name = 'claim-only';
  if (!Object.hasOwn(farmPresets, name)) name = 'balanced';
  const source = farmPresets[name];
  // The reference skips spending via its zero daily target. Our runner uses zero escrow.
  const escrowMax = name === 'claim-only' ? 0 : Math.min(source.escrowMax, 5);
  const models = ['qwen/qwen3-32b-fp8', 'qwen/qwen3-14b'];
  if (name !== 'gn-max') models.push('qwen/qwen3-8b', 'qwen/qwen3-4b');
  return {
    ...source,
    preset: name,
    escrow: Math.min(source.escrow, escrowMax),
    escrowMax,
    models,
    feeCap: 2.5,
  };
}

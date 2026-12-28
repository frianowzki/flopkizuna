// Keep the downloaded runner self-contained, including the same rules the page uses.
export function buildRunner(source, protocol, defaults = {}) {
  const ruleImport = /^import \{[^\n]+\} from '\.\/protocol\.mjs';$/m;
  const settings = 'const DOWNLOAD_DEFAULTS = {};';
  if (!source.startsWith('#!/usr/bin/env node') || !ruleImport.test(source) ||
      !source.includes(settings) || !protocol.includes('export function farmReclaimGuard')) {
    throw new Error('Runner files are out of sync. Refresh the page and try again.');
  }
  return source.replace(ruleImport, () => protocol)
    .replace(settings, () => 'const DOWNLOAD_DEFAULTS = ' + JSON.stringify(defaults) + ';');
}

// Compare N wallet JSON files: address membership, pairwise overlap, duplicates.
import { parseWalletJson } from './flop';

/**
 * @param {{id:string,name:string,text:string}[]} files
 * @returns {Promise<{
 *   files: {id,name,entries,unique,withinDup,onlyHere,errors}[],
 *   totalEntries:number, totalUnique:number, dupAddrs:number, dupEntries:number,
 *   dup: {addr:string, files:number[], count:number}[],
 *   pairwise: number[][], errors: string[]
 * }>}
 */
export async function compareFiles(files) {
  const parsed = [];
  const allErrors = [];
  for (const f of files) {
    const res = await parseWalletJson(f.text, f.name);
    const counts = new Map();
    for (const it of res.items) counts.set(it.addr, (counts.get(it.addr) || 0) + 1);
    parsed.push({ ...f, counts, entries: res.items.length, errors: res.errors });
    if (res.errors.length) allErrors.push(...res.errors);
  }

  const membership = new Map();
  parsed.forEach((p, i) => {
    for (const addr of p.counts.keys()) {
      const arr = membership.get(addr);
      if (arr) arr.push(i); else membership.set(addr, [i]);
    }
  });

  const dup = [];
  const unique = [];
  let onlyHere = parsed.map(() => 0);
  let totalEntries = 0;
  for (const p of parsed) totalEntries += p.entries;

  for (const [addr, idxs] of membership) {
    if (idxs.length > 1) {
      const count = idxs.reduce((n, i) => n + parsed[i].counts.get(addr), 0);
      dup.push({ addr, files: idxs, count });
    } else {
      onlyHere[idxs[0]]++;
    }
    unique.push({ addr, files: idxs });
  }
  dup.sort((a, b) => b.files.length - a.files.length || (a.addr < b.addr ? -1 : a.addr > b.addr ? 1 : 0));

  const n = parsed.length;
  const pairwise = Array.from({ length: n }, () => Array(n).fill(0));
  for (const d of dup) {
    for (const i of d.files) {
      for (const j of d.files) if (i !== j) pairwise[i][j]++;
    }
  }

  const fileRows = parsed.map((p, i) => ({
    id: p.id,
    name: p.name,
    entries: p.entries,
    unique: p.counts.size,
    withinDup: p.entries - p.counts.size,
    onlyHere: onlyHere[i],
    errors: p.errors.length,
  }));

  return {
    files: fileRows,
    totalEntries,
    totalUnique: membership.size,
    dupAddrs: dup.length,
    dupEntries: dup.reduce((n2, d) => n2 + (d.count - 1), 0),
    dup,
    unique,
    pairwise,
    errors: allErrors,
  };
}

export function dupToCsv(res) {
  const head = ['address', 'file_count', 'total_entries', 'files'];
  const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [head.join(',')];
  for (const d of res.dup) {
    lines.push([esc(d.addr), d.files.length, d.count, esc(d.files.map((i) => res.files[i].name).join(' | '))].join(','));
  }
  return lines.join('\n');
}

export function dupToJson(res) {
  return JSON.stringify({
    generated_at: new Date().toISOString(),
    files: res.files.map((f) => ({ name: f.name, entries: f.entries, unique: f.unique })),
    summary: {
      files: res.files.length,
      total_entries: res.totalEntries,
      unique_addresses: res.totalUnique,
      duplicated_addresses: res.dupAddrs,
      duplicate_entries: res.dupEntries,
    },
    duplicates: res.dup.map((d) => ({
      address: d.addr,
      files: d.files.map((i) => res.files[i].name),
      total_entries: d.count,
    })),
  }, null, 1);
}

export function compressToJson(res) {
  return JSON.stringify({
    generated_at: new Date().toISOString(),
    source_files: res.files.map((f) => f.name),
    count: res.unique.length,
    addresses: res.unique.map((u) => ({ flop_ss58_address: u.addr, files: u.files.map((i) => res.files[i].name) })),
  });
}

'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Search, RefreshCw, Minimize2 } from 'lucide-react';
import { compareFiles, dupToCsv, dupToJson, compressToJson } from '@/lib/compare';
import { downloadText, short } from '@/lib/flop';
import AddrLink from './AddrLink';

const PAGE = 250;

export default function ComparePanel() {
  const [files, setFiles] = useState([]);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [scannedAt, setScannedAt] = useState(0);
  const [scannedTime, setScannedTime] = useState('');
  const [msg, setMsg] = useState('');
  const [over, setOver] = useState(false);
  const [filter, setFilter] = useState('all'); // all | every | some
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const idx = useRef(0);
  const inp = useRef(null);

  async function addFiles(list) {
    const next = [];
    for (const f of Array.from(list)) {
      try {
        const text = await f.text();
        next.push({ id: `f${++idx.current}`, name: f.name, text });
      } catch { /* ignore unreadable file */ }
    }
    if (next.length) setFiles((prev) => [...prev, ...next]);
  }

  async function scan(manual = false) {
    if (files.length < 2) { setRes(null); return; }
    setBusy(true);
    if (!manual) setMsg('');
    setLimit(PAGE);
    const t0 = Date.now();
    try {
      const r = await compareFiles(files);
      const ms = Date.now() - t0;
      setRes(r);
      setScannedAt(ms);
      setScannedTime(new Date().toLocaleTimeString());
      if (manual) {
        setMsg(`Rescanned ${r.files.length} files at ${new Date().toLocaleTimeString()} in ${ms} ms — ${r.totalEntries.toLocaleString()} rows, ${r.totalUnique.toLocaleString()} unique, ${r.dupAddrs.toLocaleString()} shared.`);
      }
    } catch (e) {
      setMsg('Scan failed: ' + String((e && e.message) || e).slice(0, 90));
    }
    setBusy(false);
  }

  useEffect(() => {
    if (files.length < 2) { setRes(null); setMsg(''); return; }
    scan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  const rows = useMemo(() => {
    if (!res) return [];
    const needle = q.trim();
    return res.dup.filter((d) => {
      if (filter === 'every' && d.files.length !== res.files.length) return false;
      if (filter === 'some' && d.files.length < 2) return false;
      if (needle && !d.addr.includes(needle)) return false;
      return true;
    });
  }, [res, filter, q]);

  function remove(id) { setFiles((prev) => prev.filter((f) => f.id !== id)); }
  function clearAll() { setFiles([]); setRes(null); setQ(''); setFilter('all'); setMsg(''); }

  function compress() {
    if (!res) return;
    const rowsBefore = res.totalEntries;
    const rowsAfter = res.unique.length;
    downloadText(`flop-compressed-${rowsAfter}.json`, compressToJson(res));
    setMsg(`Compressed ${rowsBefore.toLocaleString()} rows → ${rowsAfter.toLocaleString()} unique addresses (${(rowsBefore - rowsAfter).toLocaleString()} duplicates removed) — file downloaded.`);
  }

  const names = res ? res.files.map((f) => f.name) : [];

  return (
    <div className="grid">
      <div className="card">
        <div className="card-title">
          Compare JSON files
          <span className="tag">find addresses shared between 2 or more files</span>
        </div>

        <label
          className={`drop ${over ? 'over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files); }}
        >
          <input
            ref={inp}
            type="file" multiple accept=".json,.txt,.ndjson" style={{ display: 'none' }}
            onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
          />
          <div className="drop-title">Drop 2 or more JSON files here — or click to choose</div>
          <div className="drop-sub">Addresses only are read for the comparison. Nothing is uploaded — everything stays in this tab.</div>
        </label>

        {files.length > 0 && (
          <div className="row" style={{ marginTop: 12 }}>
            {files.map((f) => (
              <span key={f.id} className="chip">
                <span className="mono cell-clip" style={{ maxWidth: 240 }} title={f.name}>{f.name}</span>
                <button className="x" title="Remove file" onClick={() => remove(f.id)}><X size={13} /></button>
              </span>
            ))}
            <span className="spacer" />
            <button className="btn btn-sm btn-ghost" onClick={clearAll}>Clear</button>
            <button className="btn btn-sm" onClick={() => inp.current && inp.current.click()}>Add files</button>
          </div>
        )}
      </div>

      {files.length === 1 && (
        <div className="card"><div className="note">Add at least one more file to compare. Currently: <b>{files[0].name}</b>.</div></div>
      )}

      {busy && !res && (
        <div className="card"><div className="note">Scanning {files.length} files…</div></div>
      )}

      {res && (
        <>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(196px, 1fr))' }}>
            <div className="stat" style={{ '--sc': 'var(--p1)' }}><div className="stat-k">Files</div><div className="stat-v">{res.files.length}</div><div className="stat-s">{res.files.map((f) => f.entries.toLocaleString()).join(' · ')} entries</div></div>
            <div className="stat" style={{ '--sc': 'var(--p7)' }}><div className="stat-k">Total entries</div><div className="stat-v">{res.totalEntries.toLocaleString()}</div><div className="stat-s">rows across all files</div></div>
            <div className="stat" style={{ '--sc': 'var(--p5)' }}><div className="stat-k">Unique addresses</div><div className="stat-v">{res.totalUnique.toLocaleString()}</div><div className="stat-s">deduplicated</div></div>
            <div className="stat" style={{ '--sc': 'var(--p4)' }}><div className="stat-k">Shared addresses</div><div className="stat-v" style={{ color: res.dupAddrs ? 'var(--warn)' : 'var(--ok)' }}>{res.dupAddrs.toLocaleString()}</div><div className="stat-s">{res.dupEntries.toLocaleString()} extra duplicate rows</div></div>
          </div>

          <div className="card">
            <div className="row">
              <button className="btn" disabled={busy} onClick={() => scan(true)}>
                <RefreshCw size={14} /> {busy ? 'Scanning…' : 'Scan again'}
              </button>
              <button className="btn btn-primary" disabled={busy || !res.unique.length} onClick={compress}>
                <Minimize2 size={14} /> Compress → unique JSON
              </button>
              <span className="mut" style={{ fontSize: 12 }}>
                {res.files.length} files · {res.totalEntries.toLocaleString()} rows → {res.totalUnique.toLocaleString()} unique{scannedAt ? ` · last scan ${scannedTime} (${scannedAt} ms)` : ''}
              </span>
            </div>
            {msg && <div className="note" style={{ marginTop: 10 }}>{msg}</div>}
            {busy && res && <div className="note" style={{ marginTop: 10 }}>Scanning {files.length} files…</div>}
          </div>

          <div className="card">
            <div className="card-title">Per file <span className="tag">entries · unique · only here</span></div>
            <div className="tbl">
              <div className="tbl-head" style={{ '--cols': '2fr 0.8fr 0.8fr 0.8fr 0.8fr' }}>
                <span>File</span><span>Entries</span><span>Unique</span><span>Dup inside</span><span>Only in this file</span>
              </div>
              {res.files.map((f) => (
                <div key={f.id} className="tbl-row" style={{ '--cols': '2fr 0.8fr 0.8fr 0.8fr 0.8fr' }}>
                  <span className="mono cell-clip" title={f.name}>{f.name}</span>
                  <span className="mono">{f.entries.toLocaleString()}</span>
                  <span className="mono">{f.unique.toLocaleString()}</span>
                  <span className="mono" style={{ color: f.withinDup ? 'var(--warn)' : 'var(--mut)' }}>{f.withinDup.toLocaleString()}</span>
                  <span className="mono">{f.onlyHere.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-title">Pairwise overlap <span className="tag">addresses present in both files</span></div>
            <div style={{ overflowX: 'auto' }}>
              <table className="matrix">
                <thead>
                  <tr>
                    <th />
                    {names.map((n) => <th key={n} title={n}>{short(n, 14)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {names.map((n, i) => (
                    <tr key={n}>
                      <th title={n} style={{ textTransform: 'none', letterSpacing: 0, fontFamily: 'var(--mono)', fontSize: 12 }}>{short(n, 18)}</th>
                      {names.map((_, j) => (
                        <td key={j} className="num" style={{ color: i === j ? 'var(--mut2)' : res.pairwise[i][j] ? 'var(--warn)' : 'var(--mut)' }}>
                          {i === j ? '—' : res.pairwise[i][j].toLocaleString()}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-title">
              Duplicated addresses <span className="tag">{rows.length.toLocaleString()} of {res.dupAddrs.toLocaleString()}</span>
            </div>
            <div className="row" style={{ marginBottom: 12 }}>
              <div className="seg">
                <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All shared</button>
                <button className={filter === 'every' ? 'on' : ''} onClick={() => setFilter('every')}>In every file</button>
              </div>
              <div className="search" style={{ width: 270 }}>
                <Search size={14} />
                <input placeholder="Search address…" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} aria-label="Search address" />
                {q && (
                  <button className="search-x" type="button" title="Clear search" onClick={() => { setQ(''); setLimit(PAGE); }}>
                    <X size={12} />
                  </button>
                )}
              </div>
              <span className="spacer" />
              <button className="btn btn-sm" disabled={!res.dup.length} onClick={() => downloadText('compare-duplicates.csv', dupToCsv(res), 'text/csv')}>Export CSV</button>
              <button className="btn btn-sm" disabled={!res.dup.length} onClick={() => downloadText('compare-duplicates.json', dupToJson(res))}>Export JSON</button>
            </div>

            {rows.length === 0 ? (
              <div className="note">
                {res.dupAddrs === 0
                  ? 'No shared addresses — these files are fully disjoint.'
                  : 'No duplicate matches the current filter.'}
              </div>
            ) : (
              <>
                <div className="tbl">
                  <div className="tbl-head" style={{ '--cols': '40px 1.6fr 1.2fr 0.5fr' }}>
                    <span>#</span><span>Address</span><span>Appears in</span><span>Rows</span>
                  </div>
                  <div className="tbl-body" style={{ maxHeight: 520 }}>
                    {rows.slice(0, limit).map((d, i) => (
                      <div key={d.addr} className="tbl-row" style={{ '--cols': '40px 1.6fr 1.2fr 0.5fr' }}>
                        <span className="mono mut2">{i + 1}</span>
                        <AddrLink addr={d.addr} className="mono cell-clip" style={{ display: 'block' }} />
                        <span className="row tight" style={{ flexWrap: 'nowrap', overflow: 'hidden' }}>
                          {d.files.map((fi) => (
                            <span key={fi} className="badge warn" title={res.files[fi].name}>
                              <span className="cell-clip" style={{ maxWidth: 130 }}>{short(res.files[fi].name, 16)}</span>
                            </span>
                          ))}
                        </span>
                        <span className="mono">{d.count}</span>
                      </div>
                    ))}
                  </div>
                </div>
                {rows.length > limit && (
                  <div className="row" style={{ marginTop: 10 }}>
                    <span className="mut2" style={{ fontSize: 12 }}>Showing {limit.toLocaleString()} of {rows.length.toLocaleString()}</span>
                    <span className="spacer" />
                    <button className="btn btn-sm" onClick={() => setLimit((l) => l + PAGE * 4)}>Show more</button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

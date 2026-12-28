'use client';
import { useEffect, useMemo, useRef, useState } from 'react';

// Minimal custom dropdown (replaces the browser's native select popup).
// options: [{ value, label }] · onChange(value: string)
export default function Select({
  id, value, onChange, options, placeholder = 'Choose…', disabled = false,
  className = '', style, searchable, emptyText = 'No matches', ariaLabel,
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(-1);
  const [up, setUp] = useState(false);
  const rootRef = useRef(null);
  const searchRef = useRef(null);

  const val = value === undefined || value === null ? '' : String(value);
  const selected = useMemo(
    () => options.find((o) => String(o.value) === val) || null,
    [options, val],
  );
  const canSearch = searchable !== undefined ? searchable : options.length > 10;
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return options;
    return options.filter(
      (o) => String(o.label).toLowerCase().includes(s) || String(o.value).toLowerCase().includes(s),
    );
  }, [options, q]);

  function close() { setOpen(false); setQ(''); setHi(-1); }

  function toggle() {
    if (disabled) return;
    if (open) { close(); return; }
    const r = rootRef.current ? rootRef.current.getBoundingClientRect() : null;
    if (r) setUp(window.innerHeight - r.bottom < 300 && r.top > window.innerHeight - r.bottom);
    setOpen(true);
    setQ('');
    setHi(options.findIndex((o) => String(o.value) === val));
  }

  function pick(o) {
    if (!o) return;
    onChange(String(o.value));
    close();
  }

  // outside click / scroll / resize close
  useEffect(() => {
    if (!open) return undefined;
    function onDoc(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) close();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('pointerdown', onDoc, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDoc, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  function onKeyDown(e) {
    if (disabled) return;
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHi((h) => Math.min(list.length - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (list[hi]) pick(list[hi]);
      else if (list.length) pick(list[0]);
    } else if (e.key === 'Tab') {
      close();
    }
  }

  return (
    <div
      ref={rootRef}
      className={`csel${open ? ' open' : ''}${className ? ' ' + className : ''}`}
      style={style}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        id={id}
        className="csel-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={toggle}
      >
        <span className={`csel-val${selected ? '' : ' csel-ph'}`}>{selected ? selected.label : placeholder}</span>
        <svg className="csel-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className={`csel-pop${up ? ' up' : ''}`} role="listbox">
          {canSearch && (
            <input
              ref={searchRef}
              className="csel-search"
              type="text"
              placeholder="Search…"
              value={q}
              onChange={(e) => { setQ(e.target.value); setHi(0); }}
              autoComplete="off"
              spellCheck="false"
              autoFocus
            />
          )}
          <div className="csel-list">
            {list.length === 0 && <div className="csel-empty">{emptyText}</div>}
            {list.map((o, i) => {
              const on = String(o.value) === val;
              return (
                <button
                  key={String(o.value)}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className={`csel-opt${on ? ' on' : ''}${i === hi ? ' hi' : ''}`}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => pick(o)}
                >
                  <span className="csel-optlabel">{o.label}</span>
                  {on && (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m5 12 5 5L20 7" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

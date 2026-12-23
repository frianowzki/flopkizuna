'use client';
import { useState } from 'react';

export default function VirtualTable({ cols, head, rows, height = 380, rowH = 34, renderRow, empty = 'No data' }) {
  const [top, setTop] = useState(0);
  const total = rows ? rows.length : 0;
  const bodyH = Math.min(height, Math.max(120, total * rowH + 2));
  const start = Math.max(0, Math.floor(top / rowH) - 5);
  const end = Math.min(total, Math.ceil((top + bodyH) / rowH) + 8);
  const slice = (rows || []).slice(start, end);
  return (
    <div className="tbl">
      {head && (
        <div className="tbl-head" style={{ '--cols': cols }}>
          {head.map((h, i) => <div key={i} className="cell-clip">{h}</div>)}
        </div>
      )}
      <div className="tbl-body" style={{ height: bodyH }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
        <div style={{ height: total * rowH, position: 'relative' }}>
          {slice.map((r, i) => (
            <div key={start + i} className="tbl-row abs" style={{ '--cols': cols, top: (start + i) * rowH }}>
              {renderRow(r, start + i)}
            </div>
          ))}
          {total === 0 && <div className="mut" style={{ padding: 20 }}>{empty}</div>}
        </div>
      </div>
    </div>
  );
}

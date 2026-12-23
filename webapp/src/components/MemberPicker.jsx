// Picking one lottery member out of many: a field showing who's picked; tapped,
// it opens a searchable list. `suggested` (its name looks like the group's)
// comes first, marked ⭐.

import { useState } from 'react';

const SHOWN = 60; // rows drawn at once; searching finds the rest

const words = (s) => String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);

/** The member whose username or nickname shares the most words with the group's name, or null. */
export function suggest(groupName, members) {
  const want = words(groupName);
  let best = null;
  let score = 0;
  for (const m of members) {
    const text = `${m.username} ${m.nickname ?? ''}`.toLowerCase();
    const n = want.filter((w) => text.includes(w)).length;
    if (n > score) { best = m; score = n; }
  }
  return best;
}

/** members: [{ key, username, nickname, agent, login? }]; value: a key; fallback: the name to show when it isn't in the list. */
export default function MemberPicker({ members, value, fallback = '', suggested = null, onPick }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const current = members.find((m) => m.key === value);
  const needle = q.trim().toLowerCase();
  const hits = members.filter((m) => !needle || `${m.username} ${m.nickname ?? ''} ${m.agent ?? ''} ${m.login ?? ''}`.toLowerCase().includes(needle));
  const list = suggested && !needle ? [suggested, ...hits.filter((m) => m.key !== suggested.key)] : hits;
  const pick = (key) => { onPick(key); setOpen(false); setQ(''); };
  return (
    <div className="picker">
      <button type="button" className="field picker-field" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={`grow name${current || fallback ? '' : ' muted'}`}>
          {current ? `👤 ${current.username}${current.nickname ? ` · ${current.nickname}` : ''}` : fallback ? `👤 ${fallback}` : 'ជ្រើសសមាជិក…'}
        </span>
        <span className="muted" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="picker-list">
          {members.length > 8 && <input className="field" type="search" placeholder="🔍 ស្វែងរកឈ្មោះ…" value={q} onChange={(e) => setQ(e.target.value)} />}
          <div className="picker-items">
            {list.slice(0, SHOWN).map((m) => (
              <button type="button" key={m.key} className={`picker-item${m.key === value ? ' on' : ''}`} onClick={() => pick(m.key)}>
                <span>{suggested?.key === m.key ? '⭐ ' : ''}{m.username}{m.nickname ? <span className="muted"> · {m.nickname}</span> : null}</span>
                <span className="muted small">🧑‍💼 {[m.agent, m.login].filter(Boolean).join(' · ')}</span>
              </button>
            ))}
            {!list.length && <p className="muted small">រកមិនឃើញ «{q}»</p>}
            {list.length > SHOWN && <p className="muted small">… +{list.length - SHOWN} ទៀត — វាយឈ្មោះដើម្បីស្វែងរក</p>}
          </div>
        </div>
      )}
    </div>
  );
}

// Picking the lottery members and agents a group follows: those picked as
// chips (✕ removes one), and a button that opens the searchable list, where
// tapping a row adds or removes it. An agent comes with all its members, so
// picking it takes the place of any of them. `suggested` (its name looks like
// the group's) comes first, marked ⭐.

import { useState } from 'react';

const SHOWN = 60; // rows drawn at once; searching finds the rest
export const ICON = { agent: '🧑‍💼', member: '👤' };

const words = (s) => String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);

/** The member whose username or nickname shares the most words with the group's name, or null. */
export function suggest(groupName, options) {
  const want = words(groupName);
  let best = null;
  let score = 0;
  for (const m of options) {
    if (m.kind !== 'member') continue;
    const text = `${m.name} ${m.nickname ?? ''}`.toLowerCase();
    const n = want.filter((w) => text.includes(w)).length;
    if (n > score) { best = m; score = n; }
  }
  return best;
}

/** A login's agents, each followed by its members, as the picker's options; `more`: extra fields for each. */
export const peopleOf = (agents, more = {}) => agents.flatMap((a) => [
  { ...more, kind: 'agent', code: a.agentCode, name: a.agent, nickname: a.agentNick, agentCode: a.agentCode, count: a.members.length },
  ...a.members.map((m) => ({ ...more, kind: 'member', code: m.userCode, name: m.username, nickname: m.nickname, agentCode: a.agentCode, agent: a.agent })),
]);

/** An option as it's saved. */
export const personOf = ({ kind, code, name, agentCode, loginId }) => ({ kind, code, name, agentCode, loginId });

/** 'a, b, c +2' */
export function peopleNames(people, max = 3) {
  const names = people.slice(0, max).map((p) => `${ICON[p.kind]} ${p.name || p.code}`).join(', ');
  return people.length > max ? `${names} +${people.length - max}` : names;
}

/** options: peopleOf's (each with its loginId); value: the picked people; onChange(people). */
export default function MemberPicker({ options, value, suggested = null, onChange }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const has = (code) => value.some((p) => p.code === code);
  const needle = q.trim().toLowerCase();
  const hits = options.filter((m) => !needle || `${m.name} ${m.nickname ?? ''} ${m.agent ?? ''} ${m.login ?? ''}`.toLowerCase().includes(needle));
  const list = suggested && !needle ? [suggested, ...hits.filter((m) => m !== suggested)] : hits;
  const remove = (code) => onChange(value.filter((p) => p.code !== code));
  const toggle = (m) => {
    if (has(m.code)) return remove(m.code);
    const rest = m.kind === 'agent' ? value.filter((p) => p.agentCode !== m.code) : value;
    return onChange([...rest, personOf(m)]);
  };
  return (
    <div className="picker">
      {value.length > 0 && (
        <div className="picked">
          {value.map((p) => (
            <button type="button" key={p.code} className="chip on" aria-label={`ដក ${p.name || p.code}`} onClick={() => remove(p.code)}>
              {ICON[p.kind]} {p.name || p.code} ✕
            </button>
          ))}
        </div>
      )}
      <button type="button" className="field picker-field" aria-expanded={open} onClick={() => { setOpen(!open); setQ(''); }}>
        <span className="grow name muted">{open ? 'ចុចឈ្មោះដើម្បីជ្រើស ឬដកចេញ' : value.length ? '➕ បន្ថែមអ្នកទៀត…' : 'ជ្រើសសមាជិក ឬភ្នាក់ងារ…'}</span>
        <span className="muted" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="picker-list">
          {options.length > 8 && <input className="field" type="search" placeholder="🔍 ស្វែងរកឈ្មោះ…" value={q} onChange={(e) => setQ(e.target.value)} />}
          <div className="picker-items">
            {list.slice(0, SHOWN).map((m) => {
              const inAgent = m.kind === 'member' && has(m.agentCode);
              const on = inAgent || has(m.code);
              return (
                <button type="button" key={`${m.loginId ?? ''}:${m.code}`} className={`picker-item${on ? ' on' : ''}`} aria-pressed={on} disabled={inAgent} onClick={() => toggle(m)}>
                  <span>{on ? '✅' : '⬜'} {suggested === m ? '⭐ ' : ''}{ICON[m.kind]} {m.name}{m.nickname ? <span className="muted"> · {m.nickname}</span> : null}</span>
                  <span className="muted small">
                    {[m.kind === 'agent' ? `ភ្នាក់ងារ · សមាជិក ${m.count} នាក់` : inAgent ? `រួមក្នុងភ្នាក់ងារ ${m.agent}` : `ក្រោម ${m.agent}`, m.login].filter(Boolean).join(' · ')}
                  </span>
                </button>
              );
            })}
            {!list.length && <p className="muted small">រកមិនឃើញ «{q}»</p>}
            {list.length > SHOWN && <p className="muted small">… +{list.length - SHOWN} ទៀត — វាយឈ្មោះដើម្បីស្វែងរក</p>}
          </div>
          <button type="button" className="icon small" onClick={() => setOpen(false)}>✅ រួចរាល់</button>
        </div>
      )}
    </div>
  );
}

// ⚙️ A group's sync tab (managers), as the bot's /sync: read its payments again
// for today, this week, this month or the whole year; and for super admins the
// 📤 bank report the bot posts in the group at 21:00.

import { useState } from 'react';
import { call } from '../api.js';
import { dateOf, timeOf, todayKey } from '../format.js';
import { Switch } from './Logins.jsx';

const WHAT = [['today', '📅 ថ្ងៃនេះ'], ['week', '📆 សប្ដាហ៍នេះ'], ['month', '🗓 ខែនេះ'], ['year', '📚 ឆ្នាំនេះ']];

function BankAuto({ group, onChanged }) {
  const [on, setOn] = useState(group.bankAuto);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const change = (next) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    call('bankAuto', { groupId: group.tgId, on: next })
      .then((r) => {
        setOn(r.bankAuto);
        setNote(r.bankAuto ? `✅ បានបើក — ចាប់ផ្ដើម${r.startsToday ? 'ថ្ងៃនេះ' : 'ថ្ងៃស្អែក'} ម៉ោង 9:00 យប់` : '✅ បានបិទ');
        onChanged();
      })
      .catch((e) => setNote(`⚠️ ${e.message}`))
      .finally(() => setBusy(false));
  };
  return (
    <section className="card">
      <div className="row">
        <div className="grow">
          <strong>📤 របាយការណ៍ធនាគារ ម៉ោង 9 យប់</strong>
          <div className={`small ${on ? 'ok' : 'muted'}`}>{on ? '✅ បើក · រៀងរាល់ថ្ងៃ' : '⏸ បិទ'}</div>
        </div>
        <Switch on={on} onChange={change} label="របាយការណ៍ធនាគារ ម៉ោង 9 យប់" />
      </div>
      <p className="muted small">bot ផ្ញើរបាយការណ៍ធនាគារថ្ងៃនេះ ចូលក្រុមនេះដោយស្វ័យប្រវត្តិ រៀងរាល់ថ្ងៃ ម៉ោង 9:00 យប់ (ភ្នំពេញ)។</p>
      {note && <p className="small">{note}</p>}
    </section>
  );
}

export default function SyncPanel({ group, onChanged }) {
  const [busy, setBusy] = useState(null); // which button is running
  const [note, setNote] = useState(null);
  const [last, setLast] = useState(group.lastSyncedAt);

  const sync = async (what) => {
    setBusy(what);
    const [year, month] = todayKey().split('-');
    // One month per call: a whole year at once would be too much for one request.
    const steps = what === 'year'
      ? Array.from({ length: Number(month) }, (_, i) => ({ what: 'month', month: `${year}-${String(i + 1).padStart(2, '0')}` }))
      : [{ what, month: `${year}-${month}` }];
    let count = 0;
    let done = 0;
    try {
      for (const step of steps) {
        setNote(`⏳ កំពុង Sync…${steps.length > 1 ? ` ${done + 1}/${steps.length}` : ''}`);
        const r = await call('groupSync', { groupId: group.tgId, ...step });
        count += r.count;
        done += 1;
        setLast(r.lastSyncedAt);
      }
      setNote(`✅ Sync រួចរាល់ · ${count} ប្រតិបត្តិការ`);
    } catch (e) {
      setNote(`⚠️ ${e.message}${steps.length > 1 ? ` (បានរួច ${done}/${steps.length} ខែ)` : ''}`);
    }
    setBusy(null);
    if (done) onChanged();
  };

  return (
    <main className="content">
      <section className="card">
        <strong>🔄 Sync ប្រតិបត្តិការ</strong>
        <div className="muted small">{last ? `ចុងក្រោយ: ${dateOf(last)} ${timeOf(last)}` : 'មិនទាន់ធ្លាប់ Sync'}</div>
        <p className="muted small">អានសារបង់ប្រាក់ក្នុងក្រុមឡើងវិញ ពេលរបាយការណ៍ខ្វះប្រតិបត្តិការ។</p>
        <div className="chips">
          {WHAT.map(([what, label]) => <button key={what} className={busy === what ? 'chip on' : 'chip'} disabled={!!busy} onClick={() => sync(what)}>{label}</button>)}
        </div>
        {note && <p className="small">{note}</p>}
      </section>
      {group.role === 'super' && <BankAuto group={group} onChanged={onChanged} />}
    </main>
  );
}

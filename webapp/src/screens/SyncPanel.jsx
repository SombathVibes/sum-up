// ⚙️ A group's sync tab (managers), as the bot's /sync: read its payments again
// for today, this week, this month or the whole year; and for super admins the
// 📤 bank report the bot posts in the group every day, and its time.

import { useState } from 'react';
import { call } from '../api.js';
import { dateOf, timeOf, todayKey } from '../format.js';
import { Switch } from './Logins.jsx';

const tg = window.Telegram?.WebApp;
const WHAT = [['today', '📅 ថ្ងៃនេះ'], ['week', '📆 សប្ដាហ៍នេះ'], ['month', '🗓 ខែនេះ'], ['year', '📚 ឆ្នាំនេះ']];

function BankAuto({ group, onChanged }) {
  const [saved, setSaved] = useState({ on: group.bankAuto, time: group.bankAutoTime });
  const [time, setTime] = useState(group.bankAutoTime);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  // The switch saves at once (with the time shown); a new time alone has its own 💾.
  const save = (on) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    call('bankAuto', { groupId: group.tgId, on, time })
      .then((r) => {
        setSaved({ on: r.bankAuto, time: r.bankAutoTime });
        setTime(r.bankAutoTime);
        if (r.bankAuto) setNote(`✅ បានរក្សាទុក — ផ្ញើលើកក្រោយ ${r.startsToday ? 'ថ្ងៃនេះ' : 'ថ្ងៃស្អែក'} ម៉ោង ${r.bankAutoTime}`);
        else setNote(saved.on ? '✅ បានបិទ' : '✅ បានរក្សាទុកម៉ោង');
        onChanged();
      })
      .catch((e) => setNote(`⚠️ ${e.message}`))
      .finally(() => setBusy(false));
  };
  return (
    <section className="card autosend">
      <div className="row">
        <div className="grow">
          <strong>📤 របាយការណ៍ធនាគារប្រចាំថ្ងៃ</strong>
          <div className={`small ${saved.on ? 'ok' : 'muted'}`}>{saved.on ? `✅ បើក · ⏰ ${saved.time} រៀងរាល់ថ្ងៃ` : '⏸ បិទ'}</div>
        </div>
        <Switch on={saved.on} onChange={save} label="របាយការណ៍ធនាគារប្រចាំថ្ងៃ" />
      </div>
      <p className="muted small">តាមម៉ោងនេះ bot ផ្ញើរបាយការណ៍ធនាគារថ្ងៃនេះ ចូលក្រុមនេះដោយស្វ័យប្រវត្តិ។</p>
      <div className="row">
        <span className="small grow">⏰ ម៉ោង <span className="muted">(ភ្នំពេញ)</span></span>
        <input className="field time" type="time" aria-label="ម៉ោងផ្ញើ" value={time} disabled={busy} onChange={(e) => { if (e.target.value) { setTime(e.target.value); setNote(null); } }} />
      </div>
      {time !== saved.time && (
        <div className="row">
          <button className="icon" disabled={busy} onClick={() => setTime(saved.time)}>បោះបង់</button>
          <button className="btn grow" disabled={busy} onClick={() => save(saved.on)}>{busy ? 'កំពុងរក្សាទុក…' : '💾 រក្សាទុកម៉ោង'}</button>
        </div>
      )}
      {note && <p className="small">{note}</p>}
    </section>
  );
}

/** 🚪 The bot leaves the group, which then disappears from the list (nothing is deleted). */
function Leave({ group, onLeft }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const leave = () => {
    const go = () => {
      setBusy(true);
      setError(null);
      call('groupLeave', { groupId: group.tgId }).then(onLeft, (e) => { setError(e.message); setBusy(false); });
    };
    const text = `ឱ្យ bot ចាកចេញពី "${group.name}"? ក្រុមនេះនឹងមិនបង្ហាញទៀតទេ។ ទិន្នន័យមិនលុបទេ។${group.starsRenewing ? ' ⚠️ ការបង់ Telegram Stars ដោយស្វ័យប្រវត្តិមិនឈប់ទេ — អ្នកបង់ត្រូវបិទវាដោយខ្លួនឯង។' : ''}`;
    if (tg?.initData && tg.showConfirm) tg.showConfirm(text, (ok) => ok && go());
    else if (window.confirm(text)) go();
  };
  return (
    <section className="card">
      <strong>🚪 ចាកចេញពីក្រុម</strong>
      <p className="muted small">bot ចេញពីក្រុមនេះ ហើយក្រុមលែងបង្ហាញក្នុងបញ្ជី។ បញ្ចូល bot ទៅក្រុមវិញ ដើម្បីយកក្រុមមកវិញ។</p>
      <button className="btn danger" disabled={busy} onClick={leave}>{busy ? '…' : '🚪 ចាកចេញ'}</button>
      {error && <p className="small error">{error}</p>}
    </section>
  );
}

export default function SyncPanel({ group, onChanged, onLeft }) {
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
      {group.role === 'super' && <Leave group={group} onLeft={onLeft} />}
    </main>
  );
}

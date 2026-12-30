// 📊 / 🖼 One agent's month Excel or day images, sent to the admin's private
// chat with the bot, or into the group (asked first) (one of its settings pages).

import { useState } from 'react';
import { call } from '../api.js';
import { monthBounds, todayKey } from '../format.js';
import { ask } from '../nav.js';

export default function AgentFiles({ group, agents }) {
  const today = todayKey();
  const months = [0, -1, -2].map((n) => monthBounds(today, n).from.slice(0, 7));
  const [agentId, setAgentId] = useState(agents[0]?.id ?? 0);
  const [month, setMonth] = useState(months[0]);
  const [day, setDay] = useState(today);
  const [to, setTo] = useState('me');
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  if (!agents.length) return <section className="card"><p className="muted small">មិនទាន់មានបញ្ជីភ្នាក់ងារ — ចុច «🔄 ពិនិត្យ» នៅ 🔑 Login។</p></section>;

  const send = async (kind) => {
    setBusy(kind);
    setNote('⏳ កំពុងរៀបចំ…');
    try {
      // A month with many days to fetch comes in parts: asked again as long as days are added.
      for (let done = -1; ;) {
        const r = await call('agentSend', { groupId: group.tgId, agentId, kind, to, ...(kind === 'excel' ? { month } : { day }) });
        if (r.progress && r.progress.done > done) {
          done = r.progress.done;
          setNote(`⏳ កំពុងទាញទិន្នន័យ ${done}/${r.progress.total} ថ្ងៃ… សូមកុំបិទទំព័រនេះ`);
          continue;
        }
        setNote([r.sent && (to === 'group' ? `✅ បានផ្ញើទៅក្រុម ${group.name}` : '✅ បានផ្ញើទៅ chat ផ្ទាល់របស់អ្នក'), ...r.problems].filter(Boolean).join('\n'));
        break;
      }
    } catch (e) {
      setNote(`⚠️ ${e.message}`);
    }
    setBusy(null);
  };

  const start = (kind) => {
    if (to !== 'group') return send(kind);
    const agent = agents.find((a) => a.id === agentId)?.username;
    const what = kind === 'excel' ? `📊 Excel ${month.slice(5)}/${month.slice(0, 4)}` : `🖼 រូបភាព ${day.split('-').reverse().join('/')}`;
    return ask(`ផ្ញើ ${what} របស់ ${agent} ទៅក្រុម «${group.name}»? គ្រប់គ្នាក្នុងក្រុមនឹងឃើញ។`, () => send(kind));
  };

  return (
    <section className="card autosend">
      <strong>📊 Excel / 🖼 រូបភាព ភ្នាក់ងារ</strong>
      <div className="segmented small">
        <button className={to === 'me' ? 'on' : ''} disabled={!!busy} onClick={() => { setTo('me'); setNote(null); }}>👤 ផ្ញើមកខ្ញុំ</button>
        <button className={to === 'group' ? 'on' : ''} disabled={!!busy} onClick={() => { setTo('group'); setNote(null); }}>👥 ផ្ញើទៅក្រុម</button>
      </div>
      <p className="muted small">{to === 'group' ? '⚠️ គ្រប់គ្នាក្នុងក្រុមនេះនឹងឃើញឯកសារ។' : 'bot ផ្ញើឯកសារទៅ chat ផ្ទាល់របស់អ្នក។'}</p>
      <select className="field" aria-label="ភ្នាក់ងារ" value={agentId} onChange={(e) => { setAgentId(Number(e.target.value)); setNote(null); }}>
        {agents.map((a) => <option key={a.id} value={a.id}>🧑‍💼 {a.username}{a.nickname ? ` · ${a.nickname}` : ''}</option>)}
      </select>
      <div className="row">
        <select className="field" aria-label="ខែ" value={month} onChange={(e) => setMonth(e.target.value)}>
          {months.map((m) => <option key={m} value={m}>{m.slice(5)}/{m.slice(0, 4)}</option>)}
        </select>
        <button className="btn small" disabled={!!busy} onClick={() => start('excel')}>📊 Excel</button>
      </div>
      <div className="row">
        <input className="field" type="date" aria-label="ថ្ងៃ" value={day} min={`${months[2]}-01`} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <button className="btn small" disabled={!!busy} onClick={() => start('image')}>🖼 រូបភាព</button>
      </div>
      {note && <p className="small note">{note}</p>}
    </section>
  );
}

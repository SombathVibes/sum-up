// 📊 / 🖼 One agent's (or every agent's) month Excel or day images, sent to the admin's private
// chat with the bot, or into the group (asked first) (one of its settings pages).

import { useState } from 'react';
import { call } from '../api.js';
import { monthBounds, todayKey } from '../format.js';
import { ask } from '../nav.js';

const ALL = -1; // every agent, one after another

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

  // One agent's file; a month with many days to fetch comes in parts, asked again as long as days are added.
  const sendOne = async (id, kind, show) => {
    for (let done = -1, cut = 0; ;) {
      let r;
      try {
        r = await call('agentSend', { groupId: group.tgId, agentId: id, kind, to, ...(kind === 'excel' ? { month } : { day }) });
      } catch (e) {
        // The server cut the run off (HTTP 5xx, no answer of ours): asked again, but never twice into the group.
        if (to !== 'me' || !/^HTTP 5/.test(e.message) || ++cut > 2) throw e;
        await new Promise((next) => setTimeout(next, 3000));
        continue;
      }
      if (!(r.progress && r.progress.done > done)) return r;
      done = r.progress.done;
      show(`⏳ កំពុងទាញទិន្នន័យ ${done}/${r.progress.total} ថ្ងៃ…`);
    }
  };

  const send = async (kind) => {
    setBusy(kind);
    const where = to === 'group' ? `✅ បានផ្ញើទៅក្រុម ${group.name}` : '✅ បានផ្ញើទៅ chat ផ្ទាល់របស់អ្នក';
    const picked = agentId === ALL ? agents : agents.filter((a) => a.id === agentId);
    const many = picked.length > 1;
    // One after another, so the lottery server isn't pressed; one failing doesn't stop the others.
    const lines = [];
    let sent = 0;
    for (const [i, a] of picked.entries()) {
      const show = (text) => setNote([...lines, `${many ? `${i + 1}/${picked.length} · ${a.username}: ` : ''}${text}`, 'សូមកុំបិទទំព័រនេះ'].join('\n'));
      show('⏳ កំពុងរៀបចំ…');
      try {
        const r = await sendOne(a.id, kind, show);
        if (r.sent) sent += 1;
        lines.push(...[r.sent && (many ? `✅ ${a.username}` : where), ...r.problems].filter(Boolean));
      } catch (e) {
        lines.push(`⚠️ ${many ? `${a.username}: ` : ''}${e.message}`);
      }
    }
    setNote([...lines, many && `${sent === picked.length ? where : '⚠️ បានផ្ញើ'} · ${sent}/${picked.length}`].filter(Boolean).join('\n'));
    setBusy(null);
  };

  const start = (kind) => {
    if (to !== 'group') return send(kind);
    const agent = agentId === ALL ? `ភ្នាក់ងារទាំង ${agents.length}` : agents.find((a) => a.id === agentId)?.username;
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
      <select className="field" aria-label="ភ្នាក់ងារ" value={agentId} disabled={!!busy} onChange={(e) => { setAgentId(Number(e.target.value)); setNote(null); }}>
        {agents.length > 1 && <option value={ALL}>👥 ភ្នាក់ងារទាំងអស់ ({agents.length})</option>}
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

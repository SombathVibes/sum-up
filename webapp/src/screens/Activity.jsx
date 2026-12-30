// 📜 Who changed what (super admins, in ⚙️ Settings): the latest 200 changes.

import { useEffect, useState } from 'react';
import { call } from '../api.js';
import { SkeletonCard } from '../components/Skeleton.jsx';

const LABEL = {
  'login.add': '🔑 បន្ថែម Login',
  'login.edit': '🔑 កែ Login',
  'login.delete': '🗑 លុប Login',
  'platforms.save': '🌐 Platform',
  'group.lottery': '📥 ឆ្នោតក្រុម',
  'group.autosend': '📤 ផ្ញើស្វ័យប្រវត្តិ',
  'group.agentfile': '📊 ផ្ញើឯកសារទៅក្រុម',
  'group.bankauto': '📤 របាយការណ៍ធនាគារប្រចាំថ្ងៃ',
  'group.leave': '🚪 Bot ចាកចេញពីក្រុម',
  'group.gdrive': '☁️ Google Drive ក្រុម',
  'gdrive.connect': '☁️ ភ្ជាប់ Google Drive',
  'gdrive.remove': '☁️ ផ្ដាច់ Google Drive',
  'group.renew': '⭐ បន្តការជាវ',
  'group.lifetime': '♾ Lifetime',
  'settings.payment': '💵 ការបង់ប្រាក់',
  'team.role': '👥 តួនាទី',
  'team.super': '⭐ Super admin',
  'team.remove': '👥 ដកចេញ',
};

const when = (at) => {
  const d = new Date((at + 7 * 3600) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

export default function Activity() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => { call('activity').then((r) => setItems(r.items), setError); }, []);
  const f = q.trim().toLowerCase();
  const shown = (items ?? []).filter((x) => !f || `${x.who} ${x.target} ${x.detail} ${LABEL[x.action] ?? x.action}`.toLowerCase().includes(f));
  return (
    <section className="card">
      <p className="muted small">អ្នកណាកែអ្វី ពេលណា (៩០ ថ្ងៃចុងក្រោយ)</p>
      {error && <p className="error small">{error.message}</p>}
      {!items && !error && <SkeletonCard lines={4} />}
      {items && (
        <>
          <input className="field" placeholder="🔍 ស្វែងរក…" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="activity">
            {shown.map((x, i) => (
              <div key={i} className="item">
                <div className="small"><strong>{LABEL[x.action] ?? x.action}</strong> · {x.target}</div>
                {x.detail && <div className="small">{x.detail}</div>}
                <div className="muted small">👤 {x.who} · {when(x.at)}</div>
              </div>
            ))}
            {!shown.length && <p className="muted small">មិនទាន់មានទេ។</p>}
          </div>
        </>
      )}
    </section>
  );
}

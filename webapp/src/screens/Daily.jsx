// 🎰 A group's lottery report (one of its settings pages): the one member the
// group follows, picked from the members saved under the 🔑 logins, and an
// on/off switch. In the group, people see only this member's report and totals.
// `data` is dailyGet's answer (GroupSettings.jsx).

import { useState } from 'react';
import { call } from '../api.js';
import MemberPicker, { suggest } from '../components/MemberPicker.jsx';
import { useUnsaved } from '../nav.js';
import { Switch } from './Logins.jsx';

export default function Daily({ group, data, onSaved, onLogins }) {
  const [saved, setSaved] = useState(data.config);
  const [form, setForm] = useState(data.config);
  const [error, setError] = useState(null);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  useUnsaved(dirty);

  // Following another admin's login: a manager sees it, but can't change it.
  if (data.locked) {
    return (
      <main className="content">
        <section className="card">
          <div className={saved.enabled ? 'ok' : 'muted'}>{saved.enabled ? `✅ បើក · 👤 ${saved.memberName || saved.memberCode}` : '⏸ បិទ'}</div>
          <p className="muted small">🔒 ក្រុមនេះប្រើ Login របស់អ្នកគ្រប់គ្រងផ្សេង — មានតែ Super admin ទេដែលអាចកែបាន។</p>
        </section>
      </main>
    );
  }

  const set = (patch) => { setForm({ ...form, ...patch }); setNote(null); setError(null); };
  // Every member under every login, keyed by login + code (the same member may be under two logins).
  const members = data.logins.flatMap((l) => l.people.flatMap((a) => a.members.map((m) => ({
    ...m, key: `${l.id}:${m.userCode}`, loginId: l.id, agentCode: a.agentCode, agent: a.agent, login: data.logins.length > 1 ? `🔑 ${l.username}` : null,
  }))));
  const value = form.memberCode ? `${form.loginId}:${form.memberCode}` : '';
  // Picking someone is what turns it on; 💾 saves both together.
  const pick = (key) => {
    const m = members.find((x) => x.key === key);
    set({ enabled: true, loginId: m.loginId, memberCode: m.userCode, memberName: m.username, agentCode: m.agentCode });
  };
  const save = () => {
    setBusy(true);
    call('dailySave', { groupId: group.tgId, config: form })
      .then((r) => { setSaved(r.config); setForm(r.config); setNote(r.config.enabled ? '✅ រួចរាល់ — ក្រុមនេះអាចមើលរបាយការណ៍ឆ្នោតតាម /menu' : '✅ បានបិទ'); onSaved(); })
      .catch((e) => setError(e.parameters?.field === 'member' ? new Error('សូមជ្រើសសមាជិកជាមុន') : e))
      .finally(() => setBusy(false));
  };

  if (!members.length && !saved.loginId) {
    return (
      <main className="content">
        <section className="card">
          <strong>{data.logins.length ? 'Login មិនទាន់មានសមាជិក' : 'ត្រូវការ Login ឆ្នោតជាមុន'}</strong>
          <p className="muted small">{data.logins.length ? 'បើក Login ហើយចុច «🔄 ពិនិត្យ» ដើម្បីទាញបញ្ជីសមាជិក។' : 'បន្ថែម Username និង Password ម្ដង — រួចត្រឡប់មកជ្រើសសមាជិកសម្រាប់ក្រុមនេះ។'}</p>
          <button className="btn" onClick={onLogins}>{data.logins.length ? '🔑 បើក Login' : '➕ បន្ថែម Login'}</button>
        </section>
      </main>
    );
  }

  return (
    <main className="content">
      <section className="card">
        <strong>① ជ្រើសសមាជិកសម្រាប់ក្រុមនេះ</strong>
        <p className="muted small">ក្នុងក្រុម គេឃើញតែរបាយការណ៍របស់សមាជិកនេះប៉ុណ្ណោះ។ ⭐ = ឈ្មោះស្រដៀងឈ្មោះក្រុម។</p>
        <MemberPicker members={members} value={value} fallback={form.memberName || form.memberCode} suggested={suggest(group.name, members)} onPick={pick} />
      </section>
      <section className="card">
        <div className="row">
          <div className="grow">
            <strong>② បើករបាយការណ៍ឆ្នោត</strong>
            <div className={`small ${form.enabled ? 'ok' : 'muted'}`}>{form.enabled ? '✅ បើក' : '⏸ បិទ'}</div>
          </div>
          <Switch on={form.enabled} onChange={(enabled) => (enabled && !form.memberCode ? setError(new Error('សូមជ្រើសសមាជិកជាមុន')) : set({ enabled }))} label="របាយការណ៍ឆ្នោត" />
        </div>
      </section>
      {error && <p className="error">⚠️ {error.message}</p>}
      {note && <p className="small">{note}</p>}
      {dirty && (
        <div className="savebar">
          <button className="icon" disabled={busy} onClick={() => { setForm(saved); setNote(null); setError(null); }}>បោះបង់</button>
          <button className="btn grow" disabled={busy} onClick={save}>{busy ? 'កំពុងរក្សាទុក…' : '💾 រក្សាទុក'}</button>
        </div>
      )}
    </main>
  );
}

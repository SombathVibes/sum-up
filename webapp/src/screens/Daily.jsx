// 🎰 A group's lottery report (one of its settings pages): the members and
// agents the group follows, picked from those saved under one 🔑 login, and an
// on/off switch. In the group, people see only these, together or one by one.
// `data` is dailyGet's answer (GroupSettings.jsx).

import { useState } from 'react';
import { call } from '../api.js';
import MemberPicker, { peopleNames, peopleOf, suggest } from '../components/MemberPicker.jsx';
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
          <div className={saved.enabled ? 'ok' : 'muted'}>{saved.enabled ? `✅ បើក · ${peopleNames(saved.people, 10)}` : '⏸ បិទ'}</div>
          <p className="muted small">🔒 ក្រុមនេះប្រើ Login របស់អ្នកគ្រប់គ្រងផ្សេង — មានតែ Super admin ទេដែលអាចកែបាន។</p>
        </section>
      </main>
    );
  }

  const set = (patch) => { setForm({ ...form, ...patch }); setNote(null); setError(null); };
  // Every agent and member under every login; once someone is picked, only
  // that login's (a group follows one login).
  const many = data.logins.length > 1;
  const everyone = data.logins.flatMap((l) => peopleOf(l.people, { loginId: l.id, login: many ? `🔑 ${l.username}` : null }));
  const options = form.people.length ? everyone.filter((p) => p.loginId === form.loginId) : everyone;
  // Picking the first one is what turns it on, removing the last one off; 💾 saves it all together.
  const change = (people, added) => set({
    people,
    enabled: people.length > 0 && (form.people.length ? form.enabled : true),
    loginId: people.length ? added?.loginId ?? form.loginId : 0,
  });
  const save = () => {
    setBusy(true);
    call('dailySave', { groupId: group.tgId, config: form })
      .then((r) => { setSaved(r.config); setForm(r.config); setNote(r.config.enabled ? '✅ រួចរាល់ — ក្រុមនេះអាចមើលរបាយការណ៍ឆ្នោតតាម /menu' : '✅ បានបិទ'); onSaved(); })
      .catch((e) => setError(e.parameters?.field === 'member' ? new Error('សូមជ្រើសសមាជិក ឬភ្នាក់ងារជាមុន') : e.parameters?.field === 'people' ? new Error('ជ្រើសច្រើនពេក — យ៉ាងច្រើន 30 នាក់') : e))
      .finally(() => setBusy(false));
  };

  if (!everyone.length && !saved.loginId) {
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
        <strong>① ជ្រើសសមាជិក ឬភ្នាក់ងារ (បានច្រើននាក់)</strong>
        <p className="muted small">ក្នុងក្រុម គេឃើញតែរបាយការណ៍របស់អ្នកដែលបានជ្រើស — សរុបរួមគ្នា ឬម្នាក់ៗ។ 🧑‍💼 ភ្នាក់ងារ រួមទាំងសមាជិកទាំងអស់របស់គេ។ ⭐ = ឈ្មោះស្រដៀងឈ្មោះក្រុម។</p>
        <MemberPicker options={options} value={form.people} suggested={suggest(group.name, options)} onChange={change} />
        {many && form.people.length > 0 && <p className="muted small">ក្រុមមួយប្រើ Login តែមួយ — ដកអ្នកទាំងអស់ចេញ ដើម្បីជ្រើសពី Login ផ្សេង។</p>}
      </section>
      <section className="card">
        <div className="row">
          <div className="grow">
            <strong>② បើករបាយការណ៍ឆ្នោត</strong>
            <div className={`small ${form.enabled ? 'ok' : 'muted'}`}>{form.enabled ? '✅ បើក' : '⏸ បិទ'}</div>
          </div>
          <Switch on={form.enabled} onChange={(enabled) => (enabled && !form.people.length ? setError(new Error('សូមជ្រើសសមាជិក ឬភ្នាក់ងារជាមុន')) : set({ enabled }))} label="របាយការណ៍ឆ្នោត" />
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

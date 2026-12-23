// ⚙️ Settings (super admins): one list, each row a page: 🔑 the lottery logins
// (Logins.jsx) and 🌐 their platforms, 💵 the monthly price, 🏦 the account
// details customers see on ⭐ ការជាវ (defaults come from config.js), 📎 the two
// files the bot uses (payment QR, agent Excel template; also /setqr and
// /settemplate in chat) and 📜 who changed what.

import { useEffect, useRef, useState } from 'react';
import { call } from '../api.js';
import { money } from '../format.js';
import { PageHead, Row, Rows } from '../components/Rows.jsx';
import Skeleton from '../components/Skeleton.jsx';
import { ask, leave, useBack, useUnsaved } from '../nav.js';
import Activity from './Activity.jsx';
import Logins, { PlatformsForm, kh } from './Logins.jsx';

const FIELDS = [
  ['bank', '🏦 ធនាគារ', 40],
  ['accountName', '👤 ឈ្មោះគណនី', 60],
  ['accountNumber', '💳 លេខគណនី', 40],
  ['supportLink', '💬 Link ផ្ញើវិក្កយបត្រ (https://t.me/…)', 200],
];
const LABEL = { discounts: 'បញ្ចុះតម្លៃ (%)', price: 'តម្លៃ', currency: 'រូបិយប័ណ្ណ', instructions: 'សេចក្តីណែនាំ', bank: 'ធនាគារ', accountName: 'ឈ្មោះគណនី', accountNumber: 'លេខគណនី', supportLink: 'Link' };

const MAX_UPLOAD = 5 * 1024 * 1024;

/** A File's bytes as base64 (for the uploadFile endpoint). */
const toBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

/** One file setting: its state and an upload button (picks a file, sends it at once). */
function Upload({ icon, title, accept, kind, current, onDone }) {
  const input = useRef(null);
  const [state, setState] = useState(null); // null | 'busy' | { ok } | { error }
  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_UPLOAD) { setState({ error: 'ឯកសារត្រូវតែតូចជាង 5 MB' }); return; }
    setState('busy');
    try {
      const r = await call('uploadFile', { kind, name: file.name, data: await toBase64(file) });
      setState({ ok: `✅ បានរក្សាទុក ${r.name}` });
      onDone(r);
    } catch (err) {
      setState({ error: err.message });
    }
  };
  return (
    <div className="row upload">
      <div className="grow">
        <div className="small">{icon} {title}</div>
        <div className={`small ${current ? 'ok' : 'muted'}`}>{current ? `បានរក្សាទុក ✓ ${current === true ? '' : current}` : 'មិនទាន់មាន'}</div>
        {state?.ok && <div className="small">{state.ok}</div>}
        {state?.error && <div className="small error">⚠️ {state.error}</div>}
      </div>
      <input ref={input} type="file" accept={accept} hidden onChange={pick} />
      <button className="btn small" disabled={state === 'busy'} onClick={() => input.current?.click()}>
        {state === 'busy' ? 'កំពុងផ្ញើ…' : current ? '🔄 ប្តូរ' : '📤 ផ្ញើ'}
      </button>
    </div>
  );
}

/** Hundredths ↔ the text in the price box ('5', '12.5'). */
const priceText = (cents) => money(cents).replace(/,/g, '');
const priceCents = (text) => Math.round(Number(String(text).replace(/,/g, '')) * 100);
// Paying several months at once: percent off for each (lib/settings.js DISCOUNT_MONTHS).
const DISCOUNT_MONTHS = [3, 6, 12];
/** The form as the server keeps it: price in hundredths, discounts as numbers. */
const payload = (form) => ({
  ...form,
  price: priceCents(form.price),
  discounts: Object.fromEntries(DISCOUNT_MONTHS.map((m) => [m, Number(form.discounts?.[m]) || 0])),
});
/** What `months` cost after the discount, for the preview: '13.5'. */
const offer = (form, months) => priceText(Math.round(priceCents(form.price) * months * (100 - (Number(form.discounts?.[months]) || 0)) / 100));

const PAGES = {
  logins: '🔑 Login ឆ្នោត',
  platforms: '🌐 Platform',
  price: '💵 តម្លៃប្រចាំខែ',
  bank: '🏦 ព័ត៌មានបង់ប្រាក់',
  files: '📎 ឯកសារ',
  activity: '📜 សកម្មភាព',
};

export default function Settings({ startPage = null }) {
  const [page, setPage] = useState(startPage);
  const [logins, setLogins] = useState(null); // { logins, platforms, canEditPlatforms }
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);

  const fill = (r) => { setData(r); setForm({ ...r.payment, price: priceText(r.payment.price) }); };
  const loadPayment = () => { setError(null); call('settings').then(fill, setError); };
  useEffect(loadPayment, []);
  // Again on coming back to the list: the logins may have changed.
  useEffect(() => { if (!page || page === 'platforms') call('logins').then(setLogins, () => {}); window.scrollTo(0, 0); }, [page]);

  const dirty = !!form && JSON.stringify(payload(form)) !== JSON.stringify(data.payment);
  useUnsaved(dirty);
  // Leaving a page drops what wasn't saved (leave() has asked by then).
  const back = () => { if (data) fill(data); setError(data ? null : error); setSaved(null); setPage(null); };
  useBack(!!page, back);

  const set = (key) => (e) => { setForm({ ...form, [key]: e.target.value }); setSaved(null); };
  const save = () => {
    setBusy(true);
    setError(null);
    call('settingsSave', { payment: payload(form) })
      .then((r) => { fill({ ...data, payment: r.payment }); setSaved('✅ បានរក្សាទុក'); })
      .catch((e) => setError(e.parameters?.field ? new Error(`សូមពិនិត្យ «${LABEL[e.parameters.field] ?? e.parameters.field}»`) : e))
      .finally(() => setBusy(false));
  };
  /** Puts config.js's values back in this page's fields (saved with 💾). */
  const reset = (keys) => ask('ដាក់តម្លៃដើម (config.js) ត្រឡប់មកវិញ?', () => {
    const defaults = { ...data.defaults, price: priceText(data.defaults.price) };
    setForm((f) => ({ ...f, ...Object.fromEntries(keys.map((k) => [k, defaults[k]])) }));
    setSaved(null);
  });
  const saveBar = (keys) => (
    <>
      {error && <p className="error">⚠️ {error.message}</p>}
      {saved && <p className="small">{saved}</p>}
      <button className="icon wide" onClick={() => reset(keys)}>↩️ ត្រឡប់ទៅតម្លៃដើម</button>
      {dirty && (
        <div className="savebar">
          <button className="icon" disabled={busy} onClick={() => { fill(data); setError(null); }}>បោះបង់</button>
          <button className="btn grow" disabled={busy} onClick={save}>{busy ? 'កំពុងរក្សាទុក…' : '💾 រក្សាទុក'}</button>
        </div>
      )}
    </>
  );

  if (!page) {
    const list = logins?.logins;
    return (
      <main className="content">
        <Rows title="🎰 ឆ្នោត">
          <Row icon="🔑" title="Login ឆ្នោត" status={!list ? '…' : list.length ? `✅ ${kh(list.length)} Login · ${list.map((l) => l.username).join(', ')}` : 'មិនទាន់មាន — ចុចដើម្បីបន្ថែម'} tone={!list ? '' : list.length ? 'ok' : 'warn'} onClick={() => setPage('logins')} />
          {logins?.canEditPlatforms && <Row icon="🌐" title="Platform" status={logins.platforms?.length ? logins.platforms.map((p) => p.name).join(' · ') : 'មិនទាន់កំណត់'} tone={logins.platforms?.length ? '' : 'warn'} onClick={() => setPage('platforms')} />}
        </Rows>
        {error && !data && <section className="card"><p className="error small">⚠️ {error.message}</p><button className="btn small" onClick={loadPayment}>ព្យាយាមម្ដងទៀត</button></section>}
        {!data && !error && <Skeleton cards={1} lines={4} />}
        {data && (
          <Rows title="⭐ ការជាវ និងការបង់ប្រាក់">
            <Row icon="💵" title="តម្លៃប្រចាំខែ / ក្រុម" status={`${priceText(data.payment.price)} ${data.payment.currency}`} onClick={() => setPage('price')} />
            <Row icon="🏦" title="ព័ត៌មានបង់ប្រាក់" status={[data.payment.bank, data.payment.accountName].filter(Boolean).join(' · ') || 'មិនទាន់កំណត់'} tone={data.payment.bank && data.payment.accountNumber ? '' : 'warn'} onClick={() => setPage('bank')} />
            <Row icon="📎" title="QR និង Template Excel" status={`QR ${data.hasQr ? '✓' : 'មិនទាន់មាន'} · Template ${data.template ? '✓' : 'មិនទាន់មាន'}`} tone={data.hasQr && data.template ? '' : 'warn'} onClick={() => setPage('files')} />
          </Rows>
        )}
        <Rows title="ផ្សេងៗ">
          <Row icon="📜" title="សកម្មភាព" status="អ្នកណាកែអ្វី ពេលណា" onClick={() => setPage('activity')} />
        </Rows>
      </main>
    );
  }

  return (
    <main className="content">
      <PageHead title={PAGES[page]} onBack={() => leave(back)} />
      {page === 'logins' && <Logins />}
      {page === 'platforms' && (logins ? <PlatformsForm platforms={logins.platforms ?? []} onSaved={(platforms) => setLogins({ ...logins, platforms })} /> : <Skeleton cards={1} />)}
      {page === 'activity' && <Activity />}

      {page === 'price' && (
        <>
          <section className="card">
            <strong>💵 តម្លៃមួយខែ</strong>
            <div className="row">
              <input className="field grow" inputMode="decimal" aria-label="តម្លៃ" value={form.price} onChange={set('price')} />
              <div className="segmented small">
                {['USD', 'KHR'].map((c) => (
                  <button key={c} className={form.currency === c ? 'on' : ''} onClick={() => { setForm({ ...form, currency: c }); setSaved(null); }}>{c === 'USD' ? '$ USD' : '៛ KHR'}</button>
                ))}
              </div>
            </div>
            <p className="muted small">អតិថិជនឃើញតម្លៃនេះលើ ⭐ ការជាវ។</p>
          </section>
          <section className="card">
            <strong>🏷 បញ្ចុះតម្លៃ ពេលបង់ច្រើនខែ</strong>
            {DISCOUNT_MONTHS.map((m) => (
              <div key={m} className="row discount">
                <span className="small">{m} ខែ</span>
                <input className="field pct" inputMode="numeric" aria-label={`បញ្ចុះតម្លៃ ${m} ខែ`} value={form.discounts?.[m] ?? 0}
                  onChange={(e) => { setForm({ ...form, discounts: { ...form.discounts, [m]: e.target.value.replace(/[^\d]/g, '').slice(0, 2) } }); setSaved(null); }} />
                <span className="muted small">% → {offer(form, m)} {form.currency}</span>
              </div>
            ))}
          </section>
          {saveBar(['price', 'currency', 'discounts'])}
        </>
      )}

      {page === 'bank' && (
        <>
          {data.billingMode !== 'manual' && <p className="muted small">⚠️ BILLING_MODE = '{data.billingMode}' — ព័ត៌មានគណនីនេះប្រើតែពេលបង់ដោយដៃ។</p>}
          <section className="card">
            {FIELDS.map(([key, label, max]) => (
              <label key={key} className="label">
                <span className="muted small">{label}</span>
                <input className="field" value={form[key]} maxLength={max} onChange={set(key)} />
              </label>
            ))}
            <label className="label">
              <span className="muted small">📝 សេចក្តីណែនាំ</span>
              <textarea className="field" rows={3} value={form.instructions} maxLength={500} onChange={set('instructions')} />
            </label>
          </section>
          {saveBar([...FIELDS.map(([key]) => key), 'instructions'])}
        </>
      )}

      {page === 'files' && (
        <section className="card">
          <Upload icon="🖼" title="QR បង់ប្រាក់ (PNG / JPG)" accept="image/png,image/jpeg" kind="qr" current={data.hasQr}
            onDone={() => setData({ ...data, hasQr: true })} />
          <Upload icon="📊" title="Template Excel ភ្នាក់ងារ (.xlsx)" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" kind="template" current={data.template}
            onDone={(r) => setData({ ...data, template: r.name })} />
        </section>
      )}
    </main>
  );
}

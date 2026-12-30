// ⚙️ A group's settings: one list saying how each thing is set, each opening
// its own page. What needs the lottery report first says so.

import { useEffect, useState } from 'react';
import { call } from '../api.js';
import { Row, Rows } from '../components/Rows.jsx';
import Skeleton from '../components/Skeleton.jsx';
import { accessBadge, dateOf, timeOf } from '../format.js';
import { peopleNames } from '../components/MemberPicker.jsx';
import AgentFiles from './AgentFiles.jsx';
import AutoSend from './AutoSend.jsx';
import { BillingPanel } from './Billing.jsx';
import Daily from './Daily.jsx';
import GDrive from './GDrive.jsx';
import { BankAuto, Leave, SyncCard } from './SyncPanel.jsx';

export const PAGES = {
  bank: '📤 ផ្ញើរបាយការណ៍ធនាគារ',
  sync: '🔄 Sync ប្រតិបត្តិការ',
  lottery: '🎰 របាយការណ៍ឆ្នោត',
  autosend: '📤 ផ្ញើរបាយការណ៍ឆ្នោត',
  files: '📊 Excel / 🖼 រូបភាព',
  drive: '☁️ Google Drive',
  billing: '⭐ ការជាវ',
  leave: '🚪 ចាកចេញពីក្រុម',
};

export default function GroupSettings({ group, page, onPage, onChanged, onLeft, onLogins }) {
  const isSuper = group.role === 'super';
  const manages = isSuper || group.role === 'manage';
  const [data, setData] = useState(null); // dailyGet
  const [drive, setDrive] = useState(null); // gdriveGet
  const [error, setError] = useState(null);
  const load = () => {
    if (!manages) return;
    setError(null);
    call('dailyGet', { groupId: group.tgId }).then((r) => {
      setData(r);
      if (r.config.loginId) call('gdriveGet', { groupId: group.tgId }).then(setDrive, () => {});
    }, setError);
  };
  // Again on coming back to the list: a page may have changed something.
  useEffect(() => { if (!page) load(); }, [group.tgId, page]); // eslint-disable-line react-hooks/exhaustive-deps

  if (page === 'billing') return <BillingPanel group={group} onChanged={onChanged} />;
  if (page === 'bank') return <main className="content"><BankAuto group={group} onChanged={onChanged} /></main>;
  if (page === 'sync') return <main className="content"><SyncCard group={group} onChanged={onChanged} /></main>;
  if (page === 'leave') return <main className="content"><Leave group={group} onLeft={onLeft} /></main>;
  if (page && data) {
    if (page === 'lottery') return <Daily group={group} data={data} onSaved={load} onLogins={onLogins} />;
    if (page === 'autosend') return <main className="content"><AutoSend group={group} initial={data.autoSend} agents={data.agents} /></main>;
    if (page === 'files') return <main className="content"><AgentFiles group={group} agents={data.agents} /></main>;
    if (page === 'drive') return <main className="content"><GDrive group={group} /></main>;
  }

  const badge = accessBadge(group.status);
  const billing = (
    <Row icon="⭐" title="ការជាវ" status={group.status?.end ? `${badge.text} · ដល់ ${dateOf(group.status.end)}` : badge.text} tone={badge.tone} onClick={() => onPage('billing')} />
  );
  if (!manages) return <main className="content"><Rows>{billing}</Rows></main>;

  const lottery = data?.config;
  const linked = !!lottery?.loginId;
  const send = data?.autoSend;
  const account = drive?.accounts.find((a) => a.id === drive.config.accountId);
  const first = 'រៀបចំ 🎰 របាយការណ៍ឆ្នោត ជាមុន';
  return (
    <main className="content">
      <Rows title="🏦 ធនាគារ">
        {isSuper && (
          <Row icon="📤" title="ផ្ញើរបាយការណ៍ប្រចាំថ្ងៃ" status={group.bankAuto ? `✅ រៀងរាល់ថ្ងៃ ម៉ោង ${group.bankAutoTime}` : '⏸ បិទ'} tone={group.bankAuto ? 'ok' : ''} onClick={() => onPage('bank')} />
        )}
        <Row icon="🔄" title="Sync ប្រតិបត្តិការ" status={group.lastSyncedAt ? `ចុងក្រោយ ${dateOf(group.lastSyncedAt)} ${timeOf(group.lastSyncedAt)}` : 'មិនទាន់ធ្លាប់ Sync'} onClick={() => onPage('sync')} />
      </Rows>

      {error && <section className="card"><p className="error small">⚠️ {error.message}</p><button className="btn small" onClick={load}>ព្យាយាមម្ដងទៀត</button></section>}
      {!data && !error && <Skeleton cards={1} lines={4} />}
      {data && (
        <Rows title="🎰 ឆ្នោត">
          <Row icon="👤" title="សមាជិក / ភ្នាក់ងារ របស់ក្រុម" status={lottery.enabled ? `✅ ${peopleNames(lottery.people)}` : lottery.people.length ? '⏸ បិទ' : 'មិនទាន់រៀបចំ — ចុចទីនេះ'} tone={lottery.enabled ? 'ok' : lottery.people.length ? '' : 'warn'} onClick={() => onPage('lottery')} />
          <Row icon="📤" title="ផ្ញើស្វ័យប្រវត្តិ" disabled={!linked} status={!linked ? first : send.enabled ? `✅ រៀងរាល់ថ្ងៃ ម៉ោង ${send.time}` : '⏸ បិទ'} tone={linked && send.enabled ? 'ok' : ''} onClick={() => onPage('autosend')} />
          <Row icon="📊" title="ទាញ Excel / រូបភាព" disabled={!linked} status={linked ? 'ផ្ញើទៅ chat ផ្ទាល់របស់អ្នក' : first} onClick={() => onPage('files')} />
          <Row icon="☁️" title="Google Drive" disabled={!linked} status={!linked ? first : drive?.config.enabled && account ? `✅ ${account.email || account.name}` : '⏸ បិទ'} tone={linked && drive?.config.enabled && account ? 'ok' : ''} onClick={() => onPage('drive')} />
        </Rows>
      )}

      <Rows title="🏪 ក្រុម">
        {billing}
        {isSuper && <Row icon="🚪" title="ចាកចេញពីក្រុម" danger onClick={() => onPage('leave')} />}
      </Rows>
    </main>
  );
}

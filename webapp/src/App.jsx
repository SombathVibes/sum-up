// SumUp admin Mini App: Groups (search, expiry, 30-day chart), a group's report
// (date range, banks, payments, CSV), Billing (expiring groups, history, renew)
// and, for super admins, Team (roles per group) and Settings (payment details).
// Who may see what is decided by the endpoints (tgcloud/lib/endpoint.js).

import { useCallback, useEffect, useState } from 'react';
import { call } from './api.js';
import { leave } from './nav.js';
import Billing from './screens/Billing.jsx';
import Group from './screens/Group.jsx';
import Groups from './screens/Groups.jsx';
import Logins from './screens/Logins.jsx';
import Settings from './screens/Settings.jsx';
import Team from './screens/Team.jsx';
import { GroupCardSkeleton } from './components/Skeleton.jsx';

export default function App() {
  const [me, setMe] = useState(null);
  const [groups, setGroups] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('groups');
  const [open, setOpen] = useState(null); // { tgId, page?: a settings page }
  const [settingsPage, setSettingsPage] = useState(null); // ⚙️: the page to open on

  const [visit, setVisit] = useState(0);

  const load = useCallback(() => {
    setError(null);
    Promise.all([call('me'), call('groups')])
      .then(([m, g]) => { setMe(m); setGroups(g.groups); })
      .catch((e) => setError(e));
  }, []);
  useEffect(load, [load]);

  // Tapping a tab again goes back to its first page.
  const go = (next) => leave(() => { setVisit((n) => n + 1); setSettingsPage(null); setTab(next); window.scrollTo(0, 0); });

  // Only when there's nothing to show yet: a failed refresh keeps the page (and what's typed on it).
  if (error && !groups) {
    return (
      <div className="center">
        <p className="big">🔒</p>
        <p>{error.parameters?.code === 'NO_USER' || error.type === 'UNAUTHORIZED' ? 'សូមបើកពី @SumUpsBot ក្នុង Telegram។' : error.message}</p>
        <button className="btn" onClick={load}>ព្យាយាមម្ដងទៀត</button>
      </div>
    );
  }
  // The group list's shape while it loads: a few group cards with their charts.
  if (!groups) return <main className="content">{[0, 1, 2, 3].map((i) => <GroupCardSkeleton key={i} />)}</main>;

  const group = open && groups.find((g) => g.tgId === open.tgId);
  if (group) {
    return (
      <Group group={group} startPage={open.page} onClose={() => setOpen(null)} onChanged={load}
        onLogins={() => { setOpen(null); setSettingsPage('logins'); setTab('settings'); }} />
    );
  }

  return (
    <div className="app">
      <header className="header">
        <div className="grow">
          <div className="title">SumUp Admin</div>
          <div className="muted small">{me?.name}{me?.superAdmin ? ' · ⭐ Super admin' : ''}</div>
        </div>
        <button className="icon" onClick={load} aria-label="ទាញថ្មី">🔄</button>
      </header>
      {error && <p className="error small banner">⚠️ ទាញទិន្នន័យថ្មីមិនបាន: {error.message}</p>}
      {tab === 'groups' && <Groups groups={groups} onOpen={(tgId) => setOpen({ tgId })} />}
      {tab === 'billing' && <Billing groups={groups} onOpen={(tgId) => setOpen({ tgId, page: 'billing' })} />}
      {tab === 'team' && me?.superAdmin && <Team key={visit} me={me} />}
      {tab === 'settings' && me?.superAdmin && <Settings key={visit} startPage={settingsPage} />}
      {/* Managers: only their own 🔑 lottery logins (no payment, QR or template). */}
      {tab === 'settings' && !me?.superAdmin && me?.canLogins && <main className="content"><Logins /></main>}
      <nav className="tabs">
        <button className={tab === 'groups' ? 'on' : ''} onClick={() => go('groups')}>🏪 ក្រុម</button>
        <button className={tab === 'billing' ? 'on' : ''} onClick={() => go('billing')}>
          ⭐ ការជាវ{(() => { const n = groups.filter((g) => !g.status || (g.status.kind !== 'lifetime' && g.status.daysLeft <= 10)).length; return n ? <span className="dot">{n}</span> : null; })()}
        </button>
        {me?.superAdmin && <button className={tab === 'team' ? 'on' : ''} onClick={() => go('team')}>👥 ក្រុមការងារ</button>}
        {(me?.superAdmin || me?.canLogins) && <button className={tab === 'settings' ? 'on' : ''} onClick={() => go('settings')}>{me?.superAdmin ? '⚙️ ការកំណត់' : '🔑 Login'}</button>}
      </nav>
    </div>
  );
}

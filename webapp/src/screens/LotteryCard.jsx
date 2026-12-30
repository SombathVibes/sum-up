// A group's lottery numbers for the report's date range (groupLottery), shown
// only when the 📥 lottery report is on for the group: one summary card at the
// top of the report. 💵 the final result first (win/lose less 📤 សាង's user
// share) with how it adds up, then 🎰 the report and 📤 សាង (bet, payout,
// profit or loss, each with the change from the period before), and the days
// folded. Today counts with its by-draw numbers until its totals settle,
// which the card says. A group with several members or agents shows them
// together, with each one's part, or one picked from the chips.

import { useEffect, useState } from 'react';
import { call } from '../api.js';
import { riel, shortDay } from '../format.js';
import { ICON } from '../components/MemberPicker.jsx';
import { LotterySkeleton } from '../components/Skeleton.jsx';

const profit = (wl) => (wl < 0 ? `📉 ខាត ${riel(-wl)}` : `📈 ចំណេញ ${riel(wl)}`);

function versus(cur, prev) {
  if (!prev) return null;
  const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100);
  return <span className={pct < 0 ? 'down' : 'up'}>{pct > 0 ? '+' : ''}{pct}%</span>;
}

/** One side's bet, payout and profit or loss in a row of three. */
function Side({ title, side }) {
  const { total, previous } = side;
  return (
    <div className="side">
      <div className="small"><strong>{title}</strong></div>
      <div className="totals">
        <div><div className="muted small">ចាក់</div><strong>{riel(total.bet)}</strong></div>
        <div><div className="muted small">សង</div><strong>{riel(total.reward)}</strong></div>
        <div>
          <div className="muted small">{total.wl < 0 ? 'ខាត' : 'ចំណេញ'}</div>
          <strong className={total.wl < 0 ? 'bad' : 'ok'}>{riel(Math.abs(total.wl))}</strong>
          {versus(total.wl, previous?.wl)}
        </div>
      </div>
    </div>
  );
}

export default function LotteryCard({ groupId, range }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [who, setWho] = useState(''); // one of the group's people, '' = all together
  const [choices, setChoices] = useState(null); // kept while another one loads

  useEffect(() => {
    setData(null);
    setError(null);
    let current = true; // a slow answer must not replace a later choice
    call('groupLottery', { groupId, ...range, who }).then(
      (r) => { if (current) { setData(r); setChoices(r.choices ?? null); } },
      (e) => { if (current) setError(e); },
    );
    return () => { current = false; };
  }, [groupId, range, who]);

  if (data && !data.enabled) return null;
  const head = (
    <>
      <div className="row">
        <strong>🎰 របាយការណ៍ឆ្នោត</strong>
        {data?.member && !choices && <span className="muted small">{data.member}</span>}
      </div>
      {choices && (
        <div className="chips">
          <button className={`chip${who ? '' : ' on'}`} onClick={() => setWho('')}>👥 សរុប {choices.length} នាក់</button>
          {choices.map((c) => <button key={c.key} className={`chip${who === c.key ? ' on' : ''}`} onClick={() => setWho(c.key)}>{ICON[c.kind]} {c.name}</button>)}
        </div>
      )}
    </>
  );
  // Loading: a placeholder in the summary's shape (missing days may be fetched first).
  if (!data && !error) return choices ? <section className="card lottery">{head}<p className="muted small">កំពុងទាញ…</p></section> : <LotterySkeleton />;
  if (!data || !data.report) {
    return (
      <section className="card lottery">
        {head}
        {error && <p className="error">{error.message}</p>}
        {data?.error && <p className="error">{data.error}</p>}
      </section>
    );
  }

  const { report, send, final } = data;
  const empty = (s) => !s.total.bet && !s.total.reward && !s.total.wl;
  const hasSend = !empty(send);
  const live = report.today || send.today;
  // One row per day: the report's win/lose, 📤's, and the final result.
  const days = new Map();
  for (const [field, s] of [['wl', report], ['send', send]]) {
    for (const d of s.perDay) {
      const row = days.get(d.day) ?? { day: d.day, wl: 0, send: 0, live: false };
      row[field] += d.wl;
      row.live ||= !!d.live;
      days.set(d.day, row);
    }
  }
  const perDay = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));

  return (
    <section className="card lottery">
      {head}
      {empty(report) && !hasSend ? (
        <p className="muted small">មិនមានការចាក់ក្នុងរយៈពេលនេះទេ។</p>
      ) : (
        <>
          <div className="final">
            <div className="muted small">💵 សរុបចុងក្រោយ</div>
            <strong className={`big ${final.wl < 0 ? 'bad' : 'ok'}`}>{profit(final.wl)}</strong>
            {versus(final.wl, final.previous)}
            {hasSend && <div className="muted small">{riel(report.total.wl)} {send.total.wl < 0 ? '+' : '−'} សាង {riel(Math.abs(send.total.wl))}</div>}
          </div>
          <Side title="🎰 ឆ្នោត" side={report} />
          {hasSend && <Side title="📤 សាង" side={send} />}
          {data.people && (
            <table className="table">
              <thead><tr><th>ឈ្មោះ</th><th>ចាក់</th><th>💵 ចុងក្រោយ</th></tr></thead>
              <tbody>{data.people.map((p) => (
                <tr key={p.key}>
                  <td>{ICON[p.kind]} {p.name}</td>
                  <td>{riel(p.bet)}</td>
                  <td className={p.final < 0 ? 'bad' : 'ok'}>{riel(p.final)}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
          {live && <p className="muted small">🔴 រួមទាំងថ្ងៃនេះតាមរបាយការណ៍ប្រចាំវេន — តួលេខពិតចូលក្រោយបិទថ្ងៃ។</p>}
          {data.missing > 0 && <p className="muted small">⏳ ខ្វះ {data.missing} ថ្ងៃ{data.error ? ` — ${data.error}` : ''} · បើកម្ដងទៀតដើម្បីបន្ត។</p>}
          {perDay.length > 0 && (
            <details className="days">
              <summary className="small">ប្រចាំថ្ងៃ ({perDay.length})</summary>
              <table className="table">
                <thead><tr><th>ថ្ងៃ</th><th>🎰</th>{hasSend && <th>📤</th>}<th>💵</th></tr></thead>
                <tbody>{perDay.map((d) => (
                  <tr key={d.day}>
                    <td>{shortDay(d.day)}{d.live ? ' 🔴' : ''}</td>
                    <td className={d.wl < 0 ? 'bad' : ''}>{riel(d.wl)}</td>
                    {hasSend && <td>{riel(d.send)}</td>}
                    <td className={d.wl - d.send < 0 ? 'bad' : 'ok'}>{riel(d.wl - d.send)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </details>
          )}
        </>
      )}
    </section>
  );
}

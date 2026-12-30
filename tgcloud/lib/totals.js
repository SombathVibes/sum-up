// 💰 សរុប: the totals of the group's members and agents for a day, a week (Mon–Sun) or
// a month, beside the 📥 by-draw report. The numbers are their rows of
// report/ and send/total-report/all, saved per day in agent_daily_totals (lib/agents.js)
// and shared with the agent Excel; a period adds its days up.
//
// Whose: everyone under the login, an agent, a member, or all of a group's
// people (daily.js subjectOf, groupSubject), as a trailing _<who> (the user
// code, 'a' for everyone, 'g' for the group's people).
// Buttons: TOT_<who> (period picker), TOT_D_<YYYY-MM-DD>_<who>, TOT_W_<monday>_<who>,
// TOT_M_<YYYY-MM>_<who>, TOTWHO (change whose); a trailing '!' (🔄) fetches
// today again instead of using its 5-minute-old row.

import { callBudget, subjectTotals } from './agents.js';
import { addDays, addMonths, dayKey, monthKey, parseDayKey, parseMonthKey, startOf, today } from './dates.js';
import { peopleTable, resultHead, subjectLabel, subjectToken } from './daily.js';
import { col, Doc } from './rich.js';

const btn = (text, callback_data, style) => ({ text, callback_data, ...(style ? { style } : {}) });
// The week/month day table: day of the month, bet, payout, win/lose.
const DAY_COLS = [col('ថ្ងៃ', 'Day', 6), col('ចាក់', 'Bet', 10), col('សង', 'Reward', 10), col('ចំណេញ', 'W/L', 10)];
const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const riel = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');
const dm = (key) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;
const profit = (wl) => (wl < 0 ? `📉 ខាត ៛${riel(-wl)}` : `📈 ចំណេញ ៛${riel(wl)}`);

/** Monday of the week containing a day ('YYYY-MM-DD'). */
function mondayOf(key) {
  const day = parseDayKey(key);
  const weekday = new Date((startOf(day) + 7 * 3600) * 1000).getUTCDay(); // 0 = Sunday
  return dayKey(addDays(day, weekday === 0 ? -6 : 1 - weekday));
}

const daysFrom = (first, count) => Array.from({ length: count }, (_, i) => dayKey(addDays(parseDayKey(first), i)));

/**
 * A period from its button: { kind, key, days (up to today), label, prev, next }.
 * prev/next are the neighbouring periods' button data (next is null past today).
 */
export function periodOf(data) {
  const todayKey = dayKey(today());
  // The subject suffix goes onto the neighbours too.
  const [, base, tok] = /^(TOT_[DWM]_[\d-]+)(?:_(a|g|\d{1,20}))?$/.exec(data) ?? [];
  if (!base) return null;
  const p = periodOfBase(base, todayKey);
  if (!p) return null;
  const suffix = tok ? `_${tok}` : '';
  return { ...p, tok, prev: `${p.prev}${suffix}`, next: p.next && `${p.next}${suffix}` };
}

function periodOfBase(data, todayKey) {
  let m = /^TOT_D_(\d{4}-\d\d-\d\d)$/.exec(data);
  if (m && parseDayKey(m[1]) && m[1] <= todayKey) {
    const key = m[1];
    const next = dayKey(addDays(parseDayKey(key), 1));
    return {
      kind: 'day', key, days: [key],
      label: `ថ្ងៃ ${key.split('-').reverse().join('/')}`,
      prev: `TOT_D_${dayKey(addDays(parseDayKey(key), -1))}`, next: next <= todayKey ? `TOT_D_${next}` : null,
      prevLabel: 'ធៀបម្សិលមិញ',
    };
  }
  m = /^TOT_W_(\d{4}-\d\d-\d\d)$/.exec(data);
  if (m && parseDayKey(m[1]) && m[1] <= todayKey) {
    const key = mondayOf(m[1]);
    const days = daysFrom(key, 7).filter((d) => d <= todayKey);
    const next = dayKey(addDays(parseDayKey(key), 7));
    return {
      kind: 'week', key, days,
      label: `សប្ដាហ៍ ${dm(key)} – ${dm(daysFrom(key, 7)[6])}/${key.slice(0, 4)}`,
      prev: `TOT_W_${dayKey(addDays(parseDayKey(key), -7))}`, next: next <= todayKey ? `TOT_W_${next}` : null,
      prevLabel: 'ធៀបសប្ដាហ៍មុន',
    };
  }
  m = /^TOT_M_(\d{4}-\d\d)$/.exec(data);
  if (m && parseMonthKey(m[1]) && m[1] <= todayKey.slice(0, 7)) {
    const mo = parseMonthKey(m[1]);
    const last = new Date(Date.UTC(mo.y, mo.m, 0)).getUTCDate();
    const days = daysFrom(`${m[1]}-01`, last).filter((d) => d <= todayKey);
    const next = monthKey(addMonths(mo, 1));
    return {
      kind: 'month', key: m[1], days,
      label: `ខែ ${m[1].slice(5)}/${m[1].slice(0, 4)}${days.length < last ? ` (01–${days.at(-1).slice(8)})` : ''}`,
      prev: `TOT_M_${monthKey(addMonths(mo, -1))}`, next: next <= todayKey.slice(0, 7) ? `TOT_M_${next}` : null,
      prevLabel: 'ធៀបខែមុន',
    };
  }
  return null;
}

/** The comparison period's days: the previous one, cut to as many days as this one has so far. */
function previousDays(p) {
  const q = periodOf(p.prev);
  return q ? q.days.slice(0, p.days.length) : [];
}

/** TOT_<who>: pick a period for a subject. Plus changing whose (`canSwitch`), and back to the by-draw report. */
export function totalsPicker(who, { canSwitch = false } = {}) {
  const w = `_${subjectToken(who.key)}`;
  const t = dayKey(today());
  const y = dayKey(addDays(today(), -1));
  const thisMonday = mondayOf(t);
  const month = t.slice(0, 7);
  return {
    text: `<b>💰 របាយការណ៍សរុប</b>\n${escape(subjectLabel(who))}\nជ្រើសរើសរយៈពេល:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [btn('ថ្ងៃនេះ', `TOT_D_${t}${w}`), btn('ម្សិលមិញ', `TOT_D_${y}${w}`)],
        [btn('សប្ដាហ៍នេះ', `TOT_W_${thisMonday}${w}`), btn('សប្ដាហ៍មុន', `TOT_W_${dayKey(addDays(parseDayKey(thisMonday), -7))}${w}`)],
        [btn('ខែនេះ', `TOT_M_${month}${w}`), btn('ខែមុន', `TOT_M_${monthKey(addMonths(parseMonthKey(month), -1))}${w}`)],
        ...(canSwitch ? [[btn('🔀 ប្តូរអ្នក (សមាជិក / ភ្នាក់ងារ)', 'TOTWHO')]] : []),
        [btn('📋 របាយការណ៍ប្រចាំថ្ងៃ', `DRWK_0${w}`)],
        [btn('⬅️ ត្រឡប់ក្រោយ', `DRTYPE${w}`)],
      ],
    },
  };
}

/** One period's totals for a subject (`who`, daily.js subjectOf); `refresh`: today fetched again. */
export async function totalsScreen(who, data, { refresh = false, canSwitch = false } = {}) {
  const p = periodOf(data);
  if (!p) return totalsPicker(who, { canSwitch });
  const budget = callBudget(); // both periods in one Worker run
  const [cur, prev] = await Promise.all([subjectTotals(who, p.days, { budget, refresh }), subjectTotals(who, previousDays(p), { budget }).catch(() => null)]);
  const r = cur.report;
  const s = cur.send;
  const doc = new Doc()
    .title(`💰 របាយការណ៍សរុប · ${p.label}`)
    .line(`<b>${escape(subjectLabel(who))}</b>`)
    .line('');
  if (!r.commissionKhr && !r.winLoseAmountKhr && !s.commissionKhr) {
    doc.line('មិនទាន់មានការចាក់ទេ។');
  } else {
    // On top: the final result (📤's win/lose here already is the user's
    // share, send/total-report), or the normal one when there's no 📤.
    const hasSend = !!(s.commissionKhr || s.winLoseAmountKhr);
    resultHead(doc, r.winLoseAmountKhr, hasSend ? s.winLoseAmountKhr : null);
    // Between dividers: bet and payout, and the comparison with the period before.
    doc.rule().line(`🎫 ចាក់ ៛${riel(r.commissionKhr)} · 💸 សង ៛${riel(r.rewardAmountKhr)}`);
    if (r.winLoseAmountUsd) doc.line(`💵 USD: $${Number(r.winLoseAmountUsd).toFixed(2)}`);
    // Final against final: win/lose less 📤's win/lose (already the user's share).
    const before = prev && !prev.missing ? prev.report.winLoseAmountKhr - prev.send.winLoseAmountKhr : null;
    if (before) {
      const pct = Math.round(((r.winLoseAmountKhr - s.winLoseAmountKhr - before) / Math.abs(before)) * 100);
      doc.line(`${p.prevLabel} (៛${riel(before)}): ${pct > 0 ? '↗️ +' : pct < 0 ? '↘️ ' : '→ '}${pct}%`);
    }
    // The closing divider before the day table (a day has none; 📤 brings its own).
    if (p.kind !== 'day') doc.rule();
    // A week or month: the days in a table (day of the month, bet, payout and
    // win/lose), one for each side.
    const table = (field, t) => {
      if (p.kind === 'day') return;
      const rows = cur.perDay.filter((d) => d[field]).map((d) => [d.day.slice(8, 10), riel(d[field].commissionKhr), riel(d[field].rewardAmountKhr), riel(d[field].winLoseAmountKhr)]);
      doc.line('').table(DAY_COLS, rows, { total: ['Total', riel(t.commissionKhr), riel(t.rewardAmountKhr), riel(t.winLoseAmountKhr)], fold: `ប្រចាំថ្ងៃ (${rows.length})` });
    };
    table('report', r);
    // 📤 សាង below, with its own table.
    if (hasSend) {
      doc.rule().bold(`📤 សាង · ${profit(s.winLoseAmountKhr)}`).line(`🎫 ចាក់ ៛${riel(s.commissionKhr)} · 💸 សង ៛${riel(s.rewardAmountKhr)}`);
      table('send', s);
    }
    if (who.kind === 'group') {
      peopleTable(doc, cur.people.map((p) => ({
        name: p.who.name, bet: p.report.commissionKhr, reward: p.report.rewardAmountKhr, final: p.report.winLoseAmountKhr - p.send.winLoseAmountKhr,
      })));
    }
  }
  if (cur.missing) doc.line('').line(`⏳ ទាញបាន ${p.days.length - cur.missing}/${p.days.length} ថ្ងៃ — ចុច «🔄 ទាញថ្មី» ដើម្បីបន្ត។${cur.error ? `\n⚠️ ${escape(cur.error.slice(0, 160))}` : ''}`);
  const nav = [btn(`◀`, p.prev)];
  nav.push(btn('🔄 ទាញថ្មី', `${data}!`, 'success'));
  if (p.next) nav.push(btn('▶', p.next));
  return {
    ...doc.out(),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [nav, [btn('📅 រយៈពេលផ្សេង', `TOT_${subjectToken(who.key)}`), ...(canSwitch ? [btn('🔀 ប្តូរអ្នក', 'TOTWHO')] : [])], [btn('⬅️ ត្រឡប់ក្រោយ', `DRTYPE_${subjectToken(who.key)}`)]] },
  };
}

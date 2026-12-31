// Agent Excel report: each lottery agent's monthly workbook, built from the
// template a super admin sends with /settemplate (the lottery report tool's
// template.xlsx) and filled the way that tool's fill_day.py does it:
//   - day tab N, rows 4-11 (one per lottery): C/D/E sales 2D/3D/4D, G win/lose
//     (report/daily-report/all at agent level: the same numbers as fill_day.py's
//     total-report per lottery, in one call);
//   - Member Tbl_01 (B:G), one row per member with bets: date, username, 2D,
//     3D, 4D, win/lose (report/total-report/all);
//   - Member Tbl_02 (M:V), តវ៉ា: one row per protested ticket (ticket-report
//     with isProtest, one call per lottery): date, lottery, username, ticket,
//     time, 2D, 3D; a protest is only allowed before the result, so the
//     rewards stay empty and the template's តវ៉ា = −(2D + 3D);
//   - Member Tbl_03 (X:AE), សាងលេខ: date, username, 2D, 3D, reward 2D/3D,
//     win/lose (send/total-report/all);
//   - MainPage B1 month, D15/E15 agent username/nick, M_report the members.
// Agents come from a lottery login (lib/logins.js; a group's Excel uses the
// group's login), and their finished days are fetched once and kept in
// agent_daily_totals.

import { db } from 'sdk';
import { and, asc, eq, gte, lt, lte } from 'sdk/db';
import { agentDailyTotals, agents } from '../schema.js';
import { addDays, dayKey, now, parseDayKey, startOf, today } from './dates.js';
import { groupsOfLogin } from './daily.js';
import { getLogin, listLogins, loginUser, openSession, requestGate } from './logins.js';
import { copyExcelForGroup } from './gdrive.js';
import { getSetting, setSetting } from './store.js';
import { counted, memberHtml, memberValues, sheetHtml, sheetValues } from './sheetimage.js';
import { Book, getNum, hasValue, put, putFormulaIfEmpty, serial } from './xlsx.js';

/** Day-tab row → lotteryType in the API (MHSB = LEAP, MC = VN1, MT = VN2, TC = TN). */
const ROWS = { 4: 'LEAP', 5: 'VN1', 6: 'VN2', 7: 'TN', 8: 'KH', 9: 'SC', 10: 'TH', 11: 'KP' };
const ROW_OF = Object.fromEntries(Object.entries(ROWS).map(([row, type]) => [type, Number(row)]));
const DAILY_FIELDS = { C: 'betAmount2DKhr', D: 'betAmount3DKhr', E: 'betAmount4DKhr', G: 'winLoseAmountKhr' };
const T1 = { first: 4, last: 500, cols: { B: null, C: null, D: 'betAmount2DKhr', E: 'betAmount3DKhr', F: 'betAmount4DKhr', G: 'winLoseAmountKhr' } };
// Tbl_02's own fields (lt: the template's lottery code, e.g. MC); M date and O username as in T1.
const T2 = { first: 4, last: 165, cols: { M: null, N: 'lt', O: null, P: 'ticket', Q: 'time', R: 'c2', S: 'c3' } };
const T3 = { first: 4, last: 129, cols: { X: null, Y: null, AA: 'betAmount2DKhr', AB: 'betAmount3DKhr', AC: 'rewardAmount2DKhr', AD: 'rewardAmount3DKhr', AE: 'winLoseAmountKhr' } };
// Member fields kept per day: the Excel's (T1/T3) plus the totals the 💰 សរុប view shows.
const TOTAL_FIELDS = ['commissionKhr', 'rewardAmountKhr', 'winLoseAmountUsd'];
const MEMBER_FIELDS = [...new Set([...Object.values(T1.cols), ...Object.values(T3.cols), ...TOTAL_FIELDS].filter(Boolean))];
const KEEP_MONTHS = 3;
const TODAY_FRESH_S = 300; // today's saved row is reused this long
const FINAL_AFTER_S = 3600; // a day fetched this long after it ended is final
const TEMPLATE_KEY = 'agent_template'; // the template's Telegram file_id
const TEMPLATE_NAME_KEY = 'agent_template_name';

export const templateFileId = () => getSetting(TEMPLATE_KEY);
export { TEMPLATE_KEY, TEMPLATE_NAME_KEY };

const num = (v) => Number(v) || 0;
const totalBet = (r) => [1, 2, 3, 4, 5].reduce((n, d) => n + num(r[`betAmount${d}DKhr`]) + num(r[`betAmount${d}DUsd`]), 0);


/** A signed-in JSON getter for a login (getLogin with secret); `gate`: shared with other logins' (requestGate). */
function sessionFor(login, gate) {
  if (!login?.baseUrl) throw new Error('No lottery login for this.');
  const base = login.baseUrl;
  const request = openSession(login, undefined, gate);
  const json = async (path, params) => {
    const url = `${base}/${path}?${new URLSearchParams(params)}`;
    const res = await request(url);
    const body = await res.json().catch(() => null);
    if (res.ok && body) return body;
    throw new Error(`${path}: HTTP ${res.status}${body?.message ? ` — ${body.message}` : ''}`);
  };
  json.retries = () => request.retries;
  return { json, token: request.token };
}

/** The first array of user-like rows (username + userCode) anywhere in a reply. */
function userRows(o) {
  if (Array.isArray(o)) {
    if (o.length && o.every((x) => x && typeof x === 'object' && (x.username ?? x.userName) && (x.userCode ?? x.code))) return o;
    for (const x of o) { const r = userRows(x); if (r) return r; }
  } else if (o && typeof o === 'object') {
    for (const v of Object.values(o)) { const r = userRows(v); if (r) return r; }
  }
  return null;
}

/** Everyone at `level` under userCode (paged list-user-levels): [{ username, userCode, nickname }]. */
async function listUsers(json, userCode, level) {
  const out = [];
  const seen = new Set();
  for (let page = 1; page <= 40; page++) {
    const rows = userRows(await json('user/list-user-levels', { size: 50, page, userCode, filterByLevel: level })) ?? [];
    const fresh = rows.filter((r) => !seen.has(r.userCode ?? r.code));
    for (const r of fresh) {
      seen.add(r.userCode ?? r.code);
      out.push({ username: r.username ?? r.userName, userCode: r.userCode ?? r.code, nickname: r.nickname ?? '', agentCode: r.agentCode ?? null });
    }
    if (!fresh.length || rows.length < 50) break;
  }
  return out;
}

// ---------------------------------------------------------------- agents of a login
export const loginAgents = (loginId) => db.select().from(agents)
  .where(eq(agents.loginId, loginId)).orderBy(asc(agents.username)).all();

/** The agents under several logins (a group's), [] when none. */
export const agentsOfLogins = async (loginIds) => (await Promise.all(loginIds.map(loginAgents))).flat();

export const getAgent = (id) => db.select().from(agents).where(eq(agents.id, id)).get();

/** Refreshes a login's agents and their members from the API. Returns the list. */
export async function syncAgents(login) {
  const session = sessionFor(login);
  const { json } = session;
  // Every agent the login can see, whatever its level (super-senior, senior,
  // master…): with no userCode the API scopes the list by the token; with the
  // login's own code it would match only agents whose master is that code.
  const found = await listUsers(json, 'all', 'agent');
  // A login that is an agent itself: the API lists only who is under it, so
  // its own agent is added (its members come from the list below).
  const me = await loginUser(session);
  if (me.level === 'agent' && me.code && me.name && !found.some((a) => a.userCode === me.code)) {
    found.unshift({ username: me.name, userCode: me.code, nickname: me.nick, agentCode: null });
  }
  const keep = new Set(found.map((a) => a.userCode));
  for (const a of await loginAgents(login.id)) {
    if (!keep.has(a.userCode)) await db.delete(agents).where(eq(agents.id, a.id)).run();
  }
  // Every member in one paged list too (each row names its agent), rather
  // than a call per agent; an agent with none listed is asked on its own.
  const everyone = found.length ? await listUsers(json, 'all', 'member') : [];
  const byAgent = new Map();
  for (const { agentCode, ...m } of everyone) if (agentCode) byAgent.set(agentCode, [...(byAgent.get(agentCode) ?? []), m]);
  for (const { agentCode: _, ...a } of found) {
    const list = byAgent.get(a.userCode) ?? (everyone.some((m) => m.agentCode) ? [] : (await listUsers(json, a.userCode, 'member')).map(({ agentCode: __, ...m }) => m));
    const members = JSON.stringify(list);
    await db.insert(agents).values({ loginId: login.id, ...a, members })
      .onConflictDoUpdate({ target: [agents.loginId, agents.userCode], set: { username: a.username, nickname: a.nickname, members } })
      .run();
  }
  return loginAgents(login.id);
}

/** An agent's saved members; fetched (and saved) when there are none yet or `refresh`. */
async function membersOf(json, agent, { refresh = false } = {}) {
  let list = [];
  try {
    list = refresh ? [] : JSON.parse(agent.members || '[]');
  } catch {
    // broken JSON: fetch it again
  }
  if (!list.length) {
    list = (await listUsers(json, agent.userCode, 'member')).map(({ agentCode, ...m }) => m);
    agent.members = JSON.stringify(list);
    await db.update(agents).set({ members: agent.members }).where(eq(agents.id, agent.id)).run();
  }
  return list;
}

/** Is a saved agent_daily_totals row still good? Today's: for TODAY_FRESH_S; past days: once fetched after they ended. */
function isCurrent(row, day, todayKey) {
  // Not final yet (today, or yesterday in its first hour): reused for a few
  // minutes, rather than fetched again on every open.
  if (now() - row.fetchedAt < TODAY_FRESH_S) return true;
  if (day === todayKey) return false;
  return row.fetchedAt === 0 || row.fetchedAt >= startOf(addDays(parseDayKey(day), 1)) + FINAL_AFTER_S;
}

// ---------------------------------------------------------------- days
/**
 * One day of an agent: { daily, m1, m3 }, the same numbers as fill_day.py's
 * plan_for in 3 calls instead of 8 + 2 per member:
 *   - daily: report/daily-report/all at agent level has every lottery's
 *     summary (2D/3D/4D sales, win/lose), equal to total-report per lottery;
 *   - m1 / m3: report/ and send/total-report/all for the member level return
 *     all members at once; kept: this agent's members with bets.
 */
async function fetchDay(json, agent, day) {
  let mine = new Set((await membersOf(json, agent)).map((m) => m.userCode));
  const totals = { filterByLevel: 'member', filterByReportType: 'TOTAL', startDate: day, endDate: day, filterByUsername: agent.username };
  const [report, m1, m3] = await Promise.all([
    json('report/daily-report/all', { filterByReportType: 'ONE', filterByDate: day, filterByLevel: 'agent', filterByUserCode: agent.userCode }),
    json('report/total-report/all', totals),
    json('send/total-report/all', totals),
  ]);
  const daily = dailyCells((report?.data?.items ?? []).map((it) => [it.lotteryType ?? it.upperLineSale?.lotteryType, it.upperLineSale?.summary]));
  const protests = await fetchProtests(json, day, soldTypes(daily));
  // A member with bets who isn't in the saved list (a new one): refresh the list, then filter exactly.
  const looksOurs = (r) => r.username?.startsWith(agent.username) && r.userCode !== agent.userCode;
  if ([...settlements(m1), ...settlements(m3)].some((r) => !mine.has(r.userCode) && looksOurs(r) && totalBet(r) > 0)) {
    mine = new Set((await membersOf(json, agent, { refresh: true })).map((m) => m.userCode));
  }
  return { daily, m1: memberRows(m1, mine), m3: memberRows(m3, mine), ...protestField(protests, mine) };
}

/** The lotteries with sales in a day's cells (a protested ticket is still a sale, so only these can have one). */
const soldTypes = (daily) => [...new Set(Object.keys(daily).map((cell) => ROWS[cell.slice(1)]).filter(Boolean))];

/**
 * A saved day's `p` from fetchProtests' result: the list; or, when it failed,
 * no `p` (fetched again later) — with `pTry` when the API refused it, so a
 * login without that report is asked again only after PROTEST_RETRY_S.
 */
const protestField = (protests, mine) => (Array.isArray(protests) ? { p: protestRows(protests, mine) } : protests === null ? { pTry: now() } : {});
const PROTEST_RETRY_S = 6 * 3600;
/**
 * A Worker run may make 50 requests on the free plan, and a day takes up to
 * DAY_CALLS (its three reports, and ticket-report once per lottery). So a run
 * shares one budget of RUN_CALLS, the rest being left for signing in and
 * Telegram; days that don't fit count as missing and wait for the next run.
 * Its `gate` paces them all, whichever login they're for.
 */
const RUN_CALLS = 38;
const DAY_CALLS = 11;
export const callBudget = (reserve = 0) => ({ left: RUN_CALLS - reserve, gate: requestGate() });

/** Runs `fn(json)` with `calls` set aside from the budget; those it didn't use go back (a call repeated for a busy server counts again). */
async function spend(budget, calls, json, fn) {
  let used = 0;
  const before = json.retries();
  budget.left -= calls;
  try {
    return await fn((path, params) => { used++; return json(path, params); });
  } finally {
    budget.left += calls - used - (json.retries() - before);
  }
}
/** Does a saved day still need its protests (saved before them, or their fetch failed)? */
const needsProtests = (data) => !Array.isArray(data.p) && !(data.pTry && now() - data.pTry < PROTEST_RETRY_S);

/** The template's lottery code (Tbl_02's Lottery Type) for an API lotteryType: LEAP → MHSB, VN1 → MC, … */
const LT_CODE = { LEAP: 'MHSB', VN1: 'MC', VN2: 'MT', TN: 'TC', KH: 'KH', SC: 'SC', TH: 'TH', KP: 'KP' };

/** 'HH:MM' (Phnom Penh) of the API's createdAt (epoch ms, or a 'YYYY-MM-DD HH:MM:SS' / ISO string). */
function clock(v) {
  if (typeof v === 'number') return new Date(v + 7 * 3600 * 1000).toISOString().slice(11, 16);
  const m = /(\d{2}:\d{2})/.exec(String(v ?? ''));
  return m ? m[1] : '';
}

/**
 * The day's protested tickets (តវ៉ា) of everyone the login can see in the
 * lotteries `types`, from ticket-report with isProtest (one lottery per call,
 * paged): [{ userCode, username, lt, ticket, time, c2, c3, status }] (c2: 1D +
 * 2D stake, c3: 3D + 4D + 5D, in ៛; status PENDING / APPROVED). On failure:
 * null if the API refused it (a login without that report still gets its
 * days), undefined if the Worker ran out of requests or the network failed
 * (try again on the next run).
 */
async function fetchProtests(json, day, types) {
  try {
    const lists = await Promise.all(types.filter((t) => LT_CODE[t]).map(async (type) => {
      const out = [];
      const seen = new Set();
      for (let page = 1; page <= 20; page++) {
        const reply = await json('ticket-report', { filterByLotteryType: type, filterByDate: day, isProtest: true, keyword: 'all', page, size: 100 });
        const tickets = (reply?.data?.tickets ?? []).filter((t) => !seen.has(t.ticketNumber));
        for (const t of tickets) {
          seen.add(t.ticketNumber);
          const khr = (k) => num(t[k]?.totalKhr?.betAmount);
          out.push({
            userCode: t.userCode,
            username: t.username,
            lt: LT_CODE[type],
            ticket: String(t.ticketNumber ?? ''),
            time: clock(t.createdAt),
            c2: khr('total1Digit') + khr('total2Digit'),
            c3: khr('total3Digit') + khr('total4Digit') + khr('total5Digit'),
            status: String(t.protestStatus ?? ''),
          });
        }
        if (!tickets.length || (reply?.data?.tickets ?? []).length < 100) break;
      }
      return out;
    }));
    const all = lists.flat();
    if (all.length) console.log(`តវ៉ា ${day}: ${all.length} ticket(s) ${JSON.stringify(Object.fromEntries([...new Set(all.map((t) => t.status))].map((s) => [s, all.filter((t) => t.status === s).length])))}`);
    return all;
  } catch (e) {
    const msg = String(e?.message ?? e);
    console.warn(`តវ៉ា ${day}: ticket-report failed —`, msg);
    return /: HTTP 4\d\d/.test(msg) ? null : undefined;
  }
}

/** This agent's members' protests (all statuses kept; sheetimage counted() picks the ones that count), by time. */
const protestRows = (all, mine) => (all === null ? null : all
  .filter((t) => mine.has(t.userCode))
  .sort((a, b) => a.username.localeCompare(b.username) || a.time.localeCompare(b.time))
  .map(({ userCode, ...t }) => t));

const settlements = (reply) => reply?.data?.settlements ?? [];

/** A day tab's cells ({ C4: …, G5: … }) from [lotteryType, summary] pairs. */
function dailyCells(pairs) {
  const daily = {};
  for (const [type, s] of pairs) {
    const row = ROW_OF[type];
    if (!s || !row) continue;
    for (const [col, field] of Object.entries(DAILY_FIELDS)) if (num(s[field])) daily[`${col}${row}`] = num(s[field]);
  }
  return daily;
}

/** The kept fields of a total-report reply's rows for the members in `mine` (user codes) with bets, by username. */
const memberRows = (reply, mine) => settlements(reply)
  .filter((r) => mine.has(r.userCode) && totalBet(r) > 0)
  .sort((a, b) => a.username.localeCompare(b.username))
  .map((r) => Object.fromEntries([['username', r.username], ['userCode', r.userCode], ...MEMBER_FIELDS.map((f) => [f, num(r[f])])]));

/**
 * A day's totals for every agent under a login in three calls (the scheduled
 * run): the agent-level by-draw report (one row per agent and draw, by
 * username) for the day tab, and report/ and send/total-report/all at member
 * level with no agent filter, which list every member under the login; each
 * agent gets its own members' rows, saved as fetchDay would. `agentReport`:
 * the agent-level by-draw reply when the caller already has it (the run's
 * agent reports), so it isn't asked for twice. Returns { agents (count), error }.
 */
export async function collectLoginDay(login, day, { agentReport = null } = {}) {
  const { json } = sessionFor(login);
  let list = await loginAgents(login.id);
  if (!list.length) list = await syncAgents(login);
  const totals = { filterByLevel: 'member', filterByReportType: 'TOTAL', startDate: day, endDate: day };
  let replies;
  try {
    replies = await Promise.all([
      agentReport ?? json('report/daily-report/all', { filterByReportType: 'ONE', filterByDate: day, filterByLevel: 'agent' }),
      json('report/total-report/all', totals),
      json('send/total-report/all', totals),
    ]);
  } catch (e) {
    return { agents: list.length, error: e.message };
  }
  const [report, m1, m3] = replies;
  // Protests in the lotteries anyone under the login sold that day.
  const sold = (report?.data?.items ?? []).filter((it) => (it.upperLineSale?.items ?? []).some((r) => num(r.betAmountKhr) || num(r.betAmount2DKhr) || num(r.betAmount3DKhr) || num(r.betAmount4DKhr)));
  const protests = await fetchProtests(json, day, sold.map((it) => it.lotteryType ?? it.upperLineSale?.lotteryType));
  const known = () => new Set(list.flatMap((a) => parseList(a.members).map((m) => m.userCode)));
  if ([...settlements(m1), ...settlements(m3)].some((r) => !known().has(r.userCode) && totalBet(r) > 0)) list = await syncAgents(login);
  for (const agent of list) {
    const mine = new Set(parseList(agent.members).map((m) => m.userCode));
    // The agent's rows per lottery, added up like the agent-level summary.
    const daily = dailyCells((report?.data?.items ?? []).map((it) => {
      const u = it.upperLineSale;
      const rows = (u?.items ?? []).filter((r) => r.username === agent.username);
      return [it.lotteryType ?? u?.lotteryType, rows.length ? Object.fromEntries(Object.values(DAILY_FIELDS).map((f) => [f, rows.reduce((n, r) => n + num(r[f]), 0)])) : null];
    }));
    const row = { data: JSON.stringify({ daily, m1: memberRows(m1, mine), m3: memberRows(m3, mine), ...protestField(protests, mine) }), fetchedAt: now() };
    await db.insert(agentDailyTotals).values({ agentCode: agent.userCode, day, ...row })
      .onConflictDoUpdate({ target: [agentDailyTotals.agentCode, agentDailyTotals.day], set: row }).run();
  }
  return { agents: list.length, error: null };
}

function parseList(text) {
  try {
    const list = JSON.parse(text || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const monthDays = (month) => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
};

/**
 * Makes sure an agent's `days` ('YYYY-MM-DD', up to today) are saved and
 * current (isCurrent; `refresh`: today again regardless), fetching the rest
 * until `budgetMs` or `budget` (callBudget) runs out. Returns { days: Map(day → data), gaps
 * (the days missing), missing (how many), total, members, error } (missing > 0: run again; error: why the last day
 * failed).
 */
export async function collectDays(login, agent, wanted, { budget = callBudget(), budgetMs = 12000, refresh = false, savedFirst = false } = {}) {
  const started = Date.now();
  const todayKey = dayKey(today());
  const days = [...new Set(wanted)].filter((d) => d <= todayKey).sort();
  const rows = days.length ? await db.select().from(agentDailyTotals)
    .where(and(eq(agentDailyTotals.agentCode, agent.userCode), gte(agentDailyTotals.day, days[0]), lte(agentDailyTotals.day, days.at(-1))))
    .all() : [];
  const saved = new Map();
  const stale = new Set(days);
  const noProtests = new Set(); // current otherwise, but without their តវ៉ា yet
  for (const r of rows) {
    if (!days.includes(r.day)) continue;
    const data = JSON.parse(r.data);
    saved.set(r.day, data); // a stale row still counts if it can't be fetched now
    if (needsProtests(data)) noProtests.add(r.day);
    // savedFirst (the Mini App): any saved day is used as it is; the cron keeps
    // them current (the lottery schedule, and yesterday until it's final).
    if ((savedFirst || isCurrent(r, r.day, todayKey)) && !(refresh && r.day === todayKey)) stale.delete(r.day);
  }
  const { json } = sessionFor(login, budget.gate);
  let error = null;
  for (const day of [...stale]) {
    if (Date.now() - started > budgetMs || budget.left < DAY_CALLS) break;
    let data;
    try {
      data = await spend(budget, DAY_CALLS, json, (counted) => fetchDay(counted, agent, day));
    } catch (e) {
      error = `${day}: ${e.message}`; // keep what was collected; the user can run it again
      break;
    }
    const row = { data: JSON.stringify(data), fetchedAt: now() };
    await db.insert(agentDailyTotals).values({ agentCode: agent.userCode, day, ...row })
      .onConflictDoUpdate({ target: [agentDailyTotals.agentCode, agentDailyTotals.day], set: row }).run();
    saved.set(day, data);
    stale.delete(day);
    noProtests.delete(day);
  }
  // Days saved without their protests: only those fetched (a few calls a day),
  // while the run has requests and time left; the rest count as missing, so
  // the user taps again.
  for (const day of [...noProtests].filter((d) => !stale.has(d))) {
    const data = saved.get(day);
    const types = soldTypes(data.daily ?? {});
    if (budget.left < types.length || Date.now() - started > budgetMs) break;
    const mine = new Set((await membersOf(json, agent)).map((m) => m.userCode));
    const fresh = { ...data, ...protestField(await spend(budget, types.length, json, (counted) => fetchProtests(counted, day, types)), mine) };
    if (needsProtests(fresh) && !fresh.pTry) break; // out of requests: next time
    if (Array.isArray(fresh.p)) delete fresh.pTry;
    await db.update(agentDailyTotals).set({ data: JSON.stringify(fresh) })
      .where(and(eq(agentDailyTotals.agentCode, agent.userCode), eq(agentDailyTotals.day, day))).run();
    saved.set(day, fresh);
    noProtests.delete(day);
  }
  const gaps = days.filter((d) => !saved.has(d) || noProtests.has(d));
  return { days: saved, gaps, missing: gaps.length, total: days.length, members: await membersOf(json, agent), error };
}

/**
 * collectDays for a month ('YYYY-MM') up to yesterday: the Excel (a day goes in
 * once it's over). `withToday`: today so far as well (📤 auto-send); when it
 * can't be fetched, the month still goes without it — unless it is 'must': then
 * today counts as missing (to be asked again later), even if an older copy is saved.
 */
export const collectMonth = async (login, agent, month, { withToday = false, budget } = {}) => {
  const todayKey = dayKey(today());
  const r = await collectDays(login, agent, monthDays(month).filter((d) => (withToday ? d <= todayKey : d < todayKey)), { budget });
  if (withToday === 'must') return r.error && !r.missing ? { ...r, gaps: [todayKey], missing: 1 } : r;
  if (r.gaps.length === 1 && r.gaps[0] === todayKey) return { ...r, gaps: [], missing: 0, total: r.days.has(todayKey) ? r.total : r.total - 1 };
  return r;
};

// ---------------------------------------------------------------- 💰 member totals
/** A login's agents with their members (fetched again), for the Mini App. */
export async function memberOptions(login) {
  const list = await syncAgents(login);
  const { json } = sessionFor(login);
  const out = [];
  for (const a of list) {
    out.push({ agentCode: a.userCode, agent: a.username, agentNick: a.nickname, members: await membersOf(json, a) });
  }
  return out;
}

/**
 * Every login for the Mini App (no secrets), with the agents and members saved
 * under it (no API call) and how many enabled groups follow it.
 */
export async function loginsOverview({ ownerId = null } = {}) {
  const out = [];
  // ownerId: a manager's own logins only (null: all, for super admins).
  for (const login of (await listLogins()).filter((l) => ownerId === null || l.ownerId === ownerId)) {
    const people = (await loginAgents(login.id)).map((a) => {
      let members = [];
      try { members = JSON.parse(a.members || '[]'); } catch { /* none */ }
      return { agentCode: a.userCode, agent: a.username, agentNick: a.nickname, members };
    });
    out.push({ ...login, people, groups: (await groupsOfLogin(login.id)).length });
  }
  return out;
}

const ZERO = () => Object.fromEntries(MEMBER_FIELDS.map((f) => [f, 0]));
const addInto = (sum, row) => { for (const f of MEMBER_FIELDS) sum[f] += num(row?.[f]); return sum; };

/**
 * How a subject's rows are found: `codes`, the agents to read (null: every
 * one), and `of(agent, row)`, whose row it is among `people` (the subject
 * itself unless it's several people), or undefined.
 */
function rowsOf(who) {
  const people = who.kind === 'group' ? who.people : [who];
  const codes = who.kind === 'all' ? null : new Set(people.map((p) => p.agentCode));
  // A member by user code (rows saved before codes were kept: by username).
  const is = (p, agent, x) => p.kind === 'all'
    || (p.agentCode === agent.userCode && (p.kind === 'agent' || (x.userCode ? x.userCode === p.code : x.username === p.name)));
  return { people, codes, of: (agent, x) => people.find((p) => is(p, agent, x)) };
}

/** Adds saved days up: `add(agent, day, { m1, m3 })`, then `out()`: { report, send, perDay, people } (people: each one's { who, report, send }). */
function adder({ people, of }) {
  const byDay = new Map();
  const each = new Map(people.map((p) => [p, { who: p, report: ZERO(), send: ZERO() }]));
  return {
    add(agent, day, { m1 = [], m3 = [] }) {
      const one = byDay.get(day) ?? { day, report: null, send: null };
      for (const [field, rows] of [['report', m1], ['send', m3]]) {
        for (const x of rows) {
          const p = of(agent, x);
          if (!p) continue;
          one[field] = addInto(one[field] ?? ZERO(), x);
          addInto(each.get(p)[field], x);
        }
      }
      byDay.set(day, one);
    },
    out() {
      const report = ZERO();
      const send = ZERO();
      const perDay = [...byDay.values()].sort((x, y) => x.day.localeCompare(y.day));
      for (const one of perDay) {
        addInto(report, one.report);
        addInto(send, one.send);
      }
      return { report, send, perDay, people: [...each.values()] };
    },
  };
}

/**
 * A subject's totals over `days` (who: daily.js subjectOf — everyone under the
 * login, one agent, one member, or a group's people), from agent_daily_totals (shared with the
 * Excel; missing or stale days fetched, `refresh`: today again): the sum of
 * the matching members' rows, so everyone/an agent is all its members.
 * Returns { report, send, perDay: [{ day, report, send }], people, missing, error }.
 */
export async function subjectTotals(who, days, { budget = callBudget(), ...opts } = {}) {
  return addLogins(who, async (part) => {
    const login = await getLogin(part.loginId, { secret: true });
    if (!login) throw new Error('The lottery login was deleted.');
    return loginTotals(login, part, days, { ...opts, budget });
  });
}

/** Runs `totals` for each login a subject's people are under, at once, and adds the results up. */
async function addLogins(who, totals) {
  const ids = who.kind === 'group' ? [...new Set(who.people.map((p) => p.loginId))] : [who.loginId];
  const all = await Promise.all(ids.map((loginId) => totals(who.kind === 'group' ? { ...who, loginId, people: who.people.filter((p) => p.loginId === loginId) } : who)));
  if (all.length === 1) return all[0];
  const byDay = new Map();
  for (const d of all.flatMap((r) => r.perDay)) {
    const one = byDay.get(d.day) ?? { day: d.day, report: null, send: null };
    for (const f of ['report', 'send']) if (d[f]) one[f] = addInto(one[f] ?? ZERO(), d[f]);
    byDay.set(d.day, one);
  }
  const sum = (f) => all.reduce((n, r) => addInto(n, r[f]), ZERO());
  const each = new Map(all.flatMap((r) => r.people).map((p) => [p.who, p]));
  return {
    report: sum('report'), send: sum('send'),
    perDay: [...byDay.values()].sort((x, y) => x.day.localeCompare(y.day)),
    people: who.people.map((p) => each.get(p)), // in the order they were picked
    missing: Math.max(...all.map((r) => r.missing)),
    error: all.find((r) => r.error)?.error ?? null,
  };
}

/** subjectTotals for people under one login (with secret). */
async function loginTotals(login, who, days, { budget, refresh = false, savedFirst = false, budgetMs = 12000 } = {}) {
  const rows = rowsOf(who);
  const has = (list, code) => list.some((a) => a.userCode === code);
  let list = await loginAgents(login.id);
  if (!list.length || [...(rows.codes ?? [])].some((c) => !has(list, c))) list = await syncAgents(login);
  // Someone whose agent is gone can't be counted: better no total than a short one.
  const gone = rows.codes && rows.people.filter((p) => !has(list, p.agentCode));
  if (gone?.length) throw new Error(`This agent isn’t under the login any more (${gone.map((p) => p.name || p.code).join(', ')}).`);
  if (!list.length) throw new Error('No agents under this login.');
  const wanted = rows.codes ? list.filter((a) => rows.codes.has(a.userCode)) : list;
  const started = Date.now();
  const sum = adder(rows);
  let missing = 0;
  let error = null;
  for (const agent of wanted) {
    const r = await collectDays(login, agent, days, { budget, refresh, savedFirst, budgetMs: Math.max(1000, budgetMs - (Date.now() - started)) });
    missing = Math.max(missing, r.missing);
    error ??= r.error;
    for (const [day, data] of r.days) sum.add(agent, day, data);
  }
  return { ...sum.out(), missing, error };
}

/**
 * subjectTotals from saved rows only, with no API call (the Mini App's group
 * list, which shows every group at once): days not saved yet count as nothing.
 * Same shape: { report, send, perDay, missing: 0, error: null }.
 */
export const savedSubjectTotals = (who, days) => addLogins(who, (part) => savedLoginTotals(part, days));

async function savedLoginTotals(who, days) {
  const rows = rowsOf(who);
  const list = await loginAgents(who.loginId);
  const wanted = rows.codes ? list.filter((a) => rows.codes.has(a.userCode)) : list;
  const sorted = [...days].sort();
  const sum = adder(rows);
  for (const agent of sorted.length ? wanted : []) {
    const saved = await db.select().from(agentDailyTotals)
      .where(and(eq(agentDailyTotals.agentCode, agent.userCode), gte(agentDailyTotals.day, sorted[0]), lte(agentDailyTotals.day, sorted.at(-1))))
      .all();
    for (const r of saved) sum.add(agent, r.day, JSON.parse(r.data));
  }
  return { ...sum.out(), missing: 0, error: null };
}

/**
 * For /dailyrun: saves yesterday for every agent of the given logins (with
 * secret), so the current month's Excel is usually ready at once. Failures
 * are only logged (the Excel button fetches what's missing).
 */
export async function collectYesterday(logins) {
  const yesterday = dayKey(addDays(today(), -1));
  // Days of months older than KEEP_MONTHS go (here, once a minute, rather than
  // on every read: a write on every Mini App open).
  const { y, m } = today();
  const cutoff = new Date(Date.UTC(y, m - 1 - KEEP_MONTHS, 1)).toISOString().slice(0, 10);
  await db.delete(agentDailyTotals).where(lt(agentDailyTotals.day, cutoff)).run();
  const budget = callBudget();
  for (const login of logins) {
    for (const agent of await loginAgents(login.id)) {
      // collectDays skips it when it's already saved and final.
      const r = await collectDays(login, agent, [yesterday], { budget }).catch((e) => ({ error: e.message }));
      if (r.error) console.error(`agent day ${agent.username} ${yesterday} failed`, r.error);
    }
  }
}

// ---------------------------------------------------------------- workbook
/** The M_report dropdown entry standing for a member: same text, else the same trailing number. */
function selectValue(username, options) {
  if (options.includes(username)) return username;
  const k = /(\d+)$/.exec(username);
  const hit = options.filter((o) => k && /(\d+)$/.exec(o) && Number(/(\d+)$/.exec(o)[1]) === Number(k[1]));
  return hit.length === 1 ? hit[0] : null;
}

/** A Member table's rows: which are taken, and by which date (row → its day number, or null when it isn't one). */
function tableRows(s, spec) {
  const dateCol = Object.keys(spec.cols)[0];
  const taken = new Map();
  for (let r = spec.first; r <= spec.last; r++) if (hasValue(s, `${dateCol}${r}`)) taken.set(r, getNum(s, `${dateCol}${r}`));
  return { spec, dateCol, taken };
}

/** Adds a day's members to a Member table (`table`: tableRows), from its first free row; not twice. */
function appendRows(s, { spec, dateCol, taken }, day, members) {
  const ds = serial(day);
  if ([...taken.values()].includes(ds)) return; // already has this date
  let next = spec.first;
  while (taken.has(next)) next++;
  if (next > spec.last || next + members.length - 1 > spec.last) throw new Error(`Member table full (rows ${spec.first}-${spec.last})`);
  for (const m of members) {
    for (const [col, field] of Object.entries(spec.cols)) {
      if (field === null) put(s, `${col}${next}`, col === dateCol ? ds : m.username);
      else if (m[field]) put(s, `${col}${next}`, m[field]);
    }
    taken.set(next, ds);
    next++;
  }
}

const NEEDED_SHEETS = ['MainPage', 'Member', 'M_report', ...Array.from({ length: 31 }, (_, i) => String(i + 1))];

/** Null when the bytes are a usable template, else what's wrong with it. */
export async function checkTemplate(bytes) {
  let bk;
  try {
    bk = await Book.open(bytes);
  } catch {
    return 'This isn’t an .xlsx file.';
  }
  const missing = NEEDED_SHEETS.filter((n) => !bk.has(n));
  return missing.length ? `Missing sheet(s): ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}` : null;
}

/** The filled workbook (bytes) for an agent's month from its saved days. */
export async function buildWorkbook(templateBytes, agent, month, days, members) {
  const bk = await Book.open(templateBytes);
  for (const name of ['MainPage', 'Member', 'M_report', '1']) {
    if (!bk.has(name)) throw new Error(`The template has no "${name}" sheet: send the lottery report template.xlsx with /settemplate.`);
  }
  const mp = await bk.sheet('MainPage');
  put(mp, 'B1', serial(`${month}-01`));
  put(mp, 'D15', agent.username);
  put(mp, 'E15', agent.nickname || null);
  for (let r = 4; r <= 34; r++) putFormulaIfEmpty(mp, `BJ${r}`, `-BI${r}`);

  // M_report staff list (the Member tables' dropdown): the agent's members, up to 16.
  const mr = await bk.sheet('M_report');
  const roster = [...members].sort((a, b) => a.username.localeCompare(b.username)).slice(0, 16);
  for (let i = 0; i < 16; i++) {
    put(mr, `E${3 + i}`, roster[i]?.username ?? null);
    put(mr, `C${3 + i}`, roster[i]?.nickname || null);
  }
  const options = roster.map((m) => m.username);
  const listed = (rows) => rows.map((r) => ({ ...r, username: selectValue(r.username, options) ?? r.username }));

  const mem = await bk.sheet('Member');
  const [t1, t2, t3] = [T1, T2, T3].map((spec) => tableRows(mem, spec));
  for (const day of [...days.keys()].sort()) {
    const { daily, m1, m3, p } = days.get(day);
    const tab = String(Number(day.slice(8)));
    const s = await bk.sheet(tab);
    for (const [ref, v] of Object.entries(daily)) put(s, ref, v);
    appendRows(mem, t1, day, listed(m1));
    appendRows(mem, t3, day, listed(m3));
    appendRows(mem, t2, day, listed((p ?? []).filter(counted)));
  }
  return bk.save();
}

// ---------------------------------------------------------------- bot screens (private admin panel)
const btn = (text, callback_data) => ({ text, callback_data });
const KH_MONTHS = ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'];
const monthLabel = (month) => `${KH_MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

/** XL: the agents under the group's logins (found through the API the first time); XLSYNC refreshes them. */
export async function agentListScreen(logins, { refresh = false } = {}) {
  const list = [];
  let note = '';
  for (const login of logins) {
    let mine = await loginAgents(login.id);
    if (refresh || !mine.length) {
      try {
        mine = await syncAgents(login);
        if (refresh && !note) note = '\n✅ បានទាញបញ្ជីថ្មី';
      } catch (e) {
        note = `\n⚠️ ${login.username}: ${e.message}`;
      }
    }
    list.push(...mine);
  }
  const rows = list.map((a) => [btn(`👤 ${a.username}`, `XLA_${a.id}`)]);
  rows.push([btn('🔄 ទាញបញ្ជីថ្មី', 'XLSYNC'), btn('⬅️ ត្រឡប់ក្រោយ', 'BACK')]);
  return {
    text: `<b>📊 Excel / 🖼 រូបភាព ភ្នាក់ងារ</b>\n${list.length ? 'ជ្រើសរើសភ្នាក់ងារ:' : 'មិនមានភ្នាក់ងារ។'}${note}`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: rows },
  };
}

/** XLA_<id>: 📄 the month's Excel, or 🖼 a day as an image. */
export function agentChoiceScreen(agent) {
  return {
    text: `<b>📊 ${agent.username}</b>${agent.nickname ? ` · ${agent.nickname}` : ''}\nជ្រើសរើស:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [btn('📄 Excel', `XLX_${agent.id}`), btn('🖼 រូបភាព', `XLI_${agent.id}`)],
        [btn('⬅️ ត្រឡប់ក្រោយ', 'XL')],
      ],
    },
  };
}

/** The days the 🖼 image can show: from the first of the month two months back, to today. */
export function imageDays() {
  const { y, m } = today();
  return { first: new Date(Date.UTC(y, m - 3, 1)).toISOString().slice(0, 10), today: dayKey(today()) };
}

/**
 * 🖼 one agent's day as two pictures: the template's day tab and its member
 * report (M_report). { caption, images: [{ fileId } | { bytes }, …] } (each
 * with `remember(fileId)` to keep a new one's Telegram file_id), or { text }
 * while days are still being fetched. A picture whose numbers haven't changed
 * is sent again from Telegram (no screenshot). `refresh`: today is fetched again.
 */
export async function agentDayImages(login, agent, day, renderImages, { refresh = false, strict = false, budget } = {}) {
  const r = await collectDays(login, agent, monthDays(day.slice(0, 7)).filter((d) => d <= day), { refresh, budget });
  // strict: not with an older copy of a day that couldn't be fetched now.
  if (r.missing || (strict && r.error)) {
    const why = r.error ? `\n⚠️ ${r.error.slice(0, 200)}` : '';
    return { text: `⏳ បានទាញ ${r.total - r.missing}/${r.total} ថ្ងៃ — ចុច «🔄 ទាញថ្មី» ដើម្បីបន្ត។${why}`, progress: { done: r.total - r.missing, total: r.total } };
  }
  const caption = `🖼 ${agent.username} · ${day.split('-').reverse().join('/')}`;
  const parts = [
    { name: 'sheet', values: sheetValues(agent, day, r.days), html: sheetHtml, width: 1180 },
    { name: 'members', values: memberValues(agent, day, r.days, r.members), html: memberHtml, width: 2000 },
  ];
  const images = [];
  const todo = [];
  for (const part of parts) {
    const key = `img:${agent.id}:${day}:${part.name}`;
    const sig = await workbookSig(['v5', part.values]); // v5: fonts built in
    let saved = null;
    try {
      saved = JSON.parse((await getSetting(key)) ?? 'null');
    } catch {
      // broken: draw it again
    }
    const remember = (fileId) => setSetting(key, JSON.stringify({ sig, fileId }));
    const image = saved?.sig === sig && saved.fileId ? { fileId: saved.fileId, remember } : { remember };
    if (!image.fileId) todo.push({ image, html: part.html(part.values), width: part.width });
    images.push(image);
  }
  // The changed ones, drawn together in one browser session.
  const drawn = await renderImages(todo.map(({ html, width }) => ({ html, width })));
  todo.forEach((t, i) => { t.image.bytes = drawn[i]; });
  return { caption, images };
}

/** XLX_<id>: this month and the two before. */
export function monthScreen(agent) {
  const { y, m } = today();
  const months = [0, 1, 2].map((i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
  return {
    text: `<b>📊 ${agent.username}</b>\nជ្រើសរើសខែ:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        ...months.map((mo) => [btn(`📅 ${monthLabel(mo)}`, `XLM_${agent.id}_${mo}`)]),
        [btn('⬅️ ត្រឡប់ក្រោយ', `XLA_${agent.id}`)],
      ],
    },
  };
}

/**
 * XLM_<id>_<YYYY-MM>: collects the month's finished days and sends the
 * workbook to chatId (the tapper's private chat; isPrivate: tapped there). Returns the screen to show afterwards (progress when
 * days are still missing, so the user taps again).
 */
// The template's bytes by file_id, kept after the first download (getFile and
// the download are two Telegram round trips); /settemplate gives a new file_id.
const templates = new Map();
async function templateBytes(api, fileId) {
  if (!templates.has(fileId)) {
    templates.clear();
    templates.set(fileId, await api.getFileContent(fileId));
  }
  return templates.get(fileId).slice(); // a copy: the workbook is built from it
}

/** A short fingerprint of everything that goes into one agent's month workbook. */
async function workbookSig(parts) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return [...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Builds (or re-sends) an agent's month Excel to chatId. With `groupId`, a copy
 * also goes to that group's ☁️ Google Drive if it has one on (a failure there is
 * reported in the text and as `cloudError`, never stops the Telegram file).
 * `withToday`, `budget`: see collectMonth. `onSend`: called just before the file goes out.
 */
export async function sendAgentExcel(login, agent, month, chatId, api, InputFile, isPrivate = true, { groupId = 0, withToday = false, budget, onSend } = {}) {
  const back = { inline_keyboard: [[btn('🔄 ម្ដងទៀត', `XLM_${agent.id}_${month}`)], [btn('⬅️ ត្រឡប់ក្រោយ', `XLX_${agent.id}`)]] };
  const fileId = await templateFileId();
  if (!fileId) return { text: '⚠️ មិនទាន់មាន template ទេ។ Super admin ផ្ញើ template.xlsx ជាមួយ caption /settemplate ក្នុង chat ជាមួយ bot។', reply_markup: back };
  const r = await collectMonth(login, agent, month, { withToday, budget });
  if (r.missing) {
    const why = r.error ? `\n⚠️ ${r.error.slice(0, 200)}` : '';
    return { text: `⏳ បានទាញ ${r.total - r.missing}/${r.total} ថ្ងៃ — ចុច «🔄 ម្ដងទៀត» ដើម្បីបន្ត។${why}`, reply_markup: back, progress: { done: r.total - r.missing, total: r.total } };
  }
  const caption = `📊 ${agent.username} · ${monthLabel(month)}${r.total ? ` · ទិន្នន័យដល់ថ្ងៃ ${[...r.days.keys()].sort().at(-1).split('-').reverse().join('/')}${r.days.has(dayKey(today())) ? ' (ថ្ងៃនេះ មិនទាន់ចប់)' : ''}` : ' · មិនទាន់មានថ្ងៃចប់'}`;
  // The same month with the same data (and template) as last time: Telegram
  // sends the file it already has, with no rebuild and no upload.
  const sentKey = `xlsx:${agent.id}:${month}`;
  const sig = await workbookSig([fileId, agent.username, agent.nickname ?? '', month, [...r.days.entries()].sort(([a], [b]) => a.localeCompare(b)), r.members, caption]);
  let sent = null;
  try {
    sent = JSON.parse((await getSetting(sentKey)) ?? 'null');
  } catch {
    // broken: build it again
  }
  const name = `${agent.username}-${month}.xlsx`;
  const done = async (getBytes) => {
    const text = `✅ បានផ្ញើ Excel ${agent.username} · ${monthLabel(month)}${isPrivate ? '' : ' ទៅ chat ផ្ទាល់របស់អ្នក'}`;
    try {
      const cloud = await copyExcelForGroup(groupId, { sig, name, getBytes });
      return { text: cloud ? `${text}\n${cloud}` : text, reply_markup: back };
    } catch (e) {
      const cloudError = String(e?.message ?? e).slice(0, 200);
      console.error('gdrive copy failed', groupId, cloudError);
      return { text: `${text}\n⚠️ ☁️ ${cloudError}`, reply_markup: back, cloudError };
    }
  };
  if (sent?.sig === sig) {
    try {
      await onSend?.();
      await api.sendDocument({ chat_id: chatId, document: sent.fileId, caption });
      return await done(() => api.getFileContent(sent.fileId));
    } catch (e) {
      if (e?.code === 403) throw e; // the user hasn't started the bot: the caller says so
      console.warn('saved Excel refused, building it again:', e?.message ?? e);
    }
  }
  const bytes = await buildWorkbook(await templateBytes(api, fileId), agent, month, r.days, r.members);
  await onSend?.();
  const message = await api.sendDocument({
    chat_id: chatId,
    document: new InputFile(bytes, name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    caption,
  });
  // The file is out: failing to remember it mustn't look like failing to send it.
  if (message?.document?.file_id) await setSetting(sentKey, JSON.stringify({ sig, fileId: message.document.file_id })).catch((e) => console.error('remember file', e?.message ?? e));
  return done(() => bytes);
}

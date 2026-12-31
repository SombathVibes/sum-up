// 📥 Lottery report. Logins (lib/logins.js) hold the API, credentials and run
// times; a group's report is switched on by picking one or more members and
// agents under a login. In the group, people see only those, together or one
// by one: the by-draw report per day (draw_reports, per login, day and
// subject) and 💰 totals (lib/totals.js). In the private admin panel super admins may also look at
// everyone under the login or any agent or member (🔀).
//
// Scheduled runs are per login (lib/schedule.js): the sync helper's cron sends
// /dailyrun at the logins' times.

import { db } from 'sdk';
import { and, eq, gte, lt, lte, or } from 'sdk/db';
import { agents, drawReports, groupLotterySettings } from '../schema.js';
import { addDays, dayKey, formatTime, now, pad2, parseDayKey, today } from './dates.js';
import { getLogin, loginUser, openSession, requestGate, REPORT_PATH, replyReason } from './logins.js';
import { col, Doc, time } from './rich.js';

const OFFSET = 7 * 3600; // Phnom Penh, UTC+7
const MAX_BODY = 300_000; // replies that aren't the lottery shape are kept cut
const KEEP_DAYS = 7; // older days are fetched again when picked
const TIMEOUT_MS = 20_000;

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------------------------------------------------------------- group settings
/** How many members and agents one group can follow. */
export const MAX_PEOPLE = 30;

/**
 * A group's settings: { enabled, loginId, loginIds, people } (off, nobody
 * when none). people: whom the group follows, [{ kind: 'member'|'agent',
 * code, name, agentCode, loginId }]; loginIds: the logins they're under;
 * loginId: the first one's (0: none). groupId is groups.id.
 */
export async function dailyConfig(groupId) {
  return configOf(await db.select().from(groupLotterySettings).where(eq(groupLotterySettings.groupId, groupId)).get());
}

function configOf(r) {
  let people = parseList(r?.people);
  // Saved before a group could follow several: its one member.
  if (!people.length && r?.memberCode) people = [{ kind: 'member', code: r.memberCode, name: r.memberName, agentCode: r.agentCode }];
  // Saved before they could be under several logins: all under the group's one.
  // Without a login (it was deleted), nobody can be followed.
  people = people.map((p) => ({ ...p, loginId: p.loginId || r.loginId })).filter((p) => p.loginId);
  return { enabled: !!r?.enabled, loginId: r?.loginId ?? 0, loginIds: loginIdsOf(people), people };
}

const loginIdsOf = (people) => [...new Set(people.map((p) => p.loginId).filter(Boolean))];

/** Whether a group's lottery report can be shown: on, with someone to follow. */
export const lotteryOn = (cfg) => cfg.enabled && !!cfg.loginId && cfg.people.length > 0;

/** 'a, b, c +2' */
export function peopleNames(people, max = 3) {
  const names = people.slice(0, max).map((p) => p.name || p.code).join(', ');
  return people.length > max ? `${names} +${people.length - max}` : names;
}

/**
 * Checks a group's new settings: { values } or { error } naming the bad field.
 * On needs a login and at least one member or agent. A member under an agent
 * that's picked too is left out: the agent's numbers already have them.
 */
export function checkDaily(input) {
  const enabled = !!input.enabled;
  // A Mini App page opened before the list existed sends its one member.
  const raw = Array.isArray(input.people) ? input.people
    : input.memberCode ? [{ kind: 'member', code: input.memberCode, name: input.memberName, agentCode: input.agentCode }] : [];
  const byCode = new Map();
  for (const p of raw) {
    const kind = p?.kind === 'agent' ? 'agent' : 'member';
    const code = String(p?.code ?? '').trim();
    const agentCode = kind === 'agent' ? code : String(p?.agentCode ?? '').trim();
    if (!/^\d{1,20}$/.test(code) || !/^\d{1,20}$/.test(agentCode)) return { error: 'member' };
    const loginId = Number(p.loginId ?? input.loginId) || 0;
    if (!loginId) return { error: 'member' };
    byCode.set(code, { kind, code, name: String(p.name ?? '').trim().slice(0, 80), agentCode, loginId });
  }
  const people = [...byCode.values()].filter((p) => p.kind === 'agent' || byCode.get(p.agentCode)?.kind !== 'agent');
  if (people.length > MAX_PEOPLE) return { error: 'people' };
  if (enabled && !people.length) return { error: 'member' };
  return { values: { enabled, loginId: people[0]?.loginId ?? 0, loginIds: loginIdsOf(people), people } };
}

export async function saveDailyConfig(groupId, values) {
  for (const id of loginIdsOf(values.people)) if (!(await getLogin(id))) throw Object.assign(new Error('login'), { field: 'member' });
  await writeConfig(groupId, values);
}

async function writeConfig(groupId, values) {
  const [first] = values.people;
  const row = {
    enabled: values.enabled, loginId: values.loginId, people: JSON.stringify(values.people),
    memberCode: first?.code ?? '', memberName: first?.name ?? '', agentCode: first?.agentCode ?? '',
  };
  await db.insert(groupLotterySettings)
    .values({ groupId, ...row })
    .onConflictDoUpdate({ target: groupLotterySettings.groupId, set: row })
    .run();
}

/** Enabled groups following someone under a login: [{ groupId, people }] (only those under it). */
export async function groupsOfLogin(loginId) {
  const rows = await db.select().from(groupLotterySettings).where(eq(groupLotterySettings.enabled, true)).all();
  return rows.map((r) => ({ groupId: r.groupId, people: configOf(r).people.filter((p) => p.loginId === loginId) }))
    .filter((g) => g.people.length);
}

/** A deleted login: its people leave the groups that followed them; a group left with nobody is switched off. */
export async function dropLoginFromGroups(loginId) {
  for (const r of await db.select().from(groupLotterySettings).all()) {
    const cfg = configOf(r);
    const people = cfg.people.filter((p) => p.loginId !== loginId);
    if (people.length === cfg.people.length) continue;
    await writeConfig(r.groupId, { enabled: cfg.enabled && people.length > 0, loginId: people[0]?.loginId ?? 0, people });
  }
}

// ---------------------------------------------------------------- saved reports
/** One day's saved report ('YYYY-MM-DD') for a subject ('' = everyone), or undefined. */
export const reportForDay = (loginId, day, subject = '') => db.select().from(drawReports)
  .where(and(eq(drawReports.loginId, loginId), eq(drawReports.day, day), eq(drawReports.subject, subject))).get();

/** Whose saved reports a subject reads: its own, or each of a group's people (each under their own login). */
const partsOf = (who) => (who.kind === 'group' ? who.people : [who]);
const savedFor = (who) => or(...partsOf(who).map((p) => and(eq(drawReports.loginId, p.loginId), eq(drawReports.subject, p.key))));

/** A day's saved reports of a group's people, by code (only those saved). */
async function savedParts(day, who) {
  const rows = await db.select().from(drawReports).where(and(eq(drawReports.day, day), savedFor(who))).all();
  return new Map(rows.map((r) => [r.subject, r]));
}

/**
 * One day's saved report for a subject, or undefined. For several people:
 * theirs added up (combineReports), from those saved; `whole`: only when
 * everyone's is there.
 */
export async function savedReport(day, who, { whole = false } = {}) {
  if (who.kind !== 'group') return reportForDay(who.loginId, day, who.key);
  const row = combineReports(day, who, await savedParts(day, who));
  return !row.ok || (whole && row.failed.length) ? undefined : row;
}

/** Days ('YYYY-MM-DD') in [from, to] that have a successful saved report for a subject (for several people: everyone's). */
export async function reportDays(from, to, who) {
  const rows = await db.select({ day: drawReports.day }).from(drawReports)
    .where(and(savedFor(who), gte(drawReports.day, from), lte(drawReports.day, to), eq(drawReports.ok, true)))
    .all();
  const count = new Map();
  for (const r of rows) count.set(r.day, (count.get(r.day) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n === partsOf(who).length).map(([day]) => day));
}

/** Snapshots are kept KEEP_DAYS days. */
export const pruneSnapshots = () => db.delete(drawReports)
  .where(lt(drawReports.day, dayKey(addDays(today(), -KEEP_DAYS)))).run();

// ---------------------------------------------------------------- subjects
// Whose report: everyone under the login (key ''), one of its agents, one
// member (key: the user code), or all the people a group follows (key 'g').

function parseList(text) {
  try {
    const list = JSON.parse(text || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** A login's saved agents (lib/agents.js syncs them), with their members parsed. */
export async function savedAgents(loginId) {
  const rows = await db.select().from(agents).where(eq(agents.loginId, loginId)).all();
  return rows.map((a) => ({ ...a, memberList: parseList(a.members) })).sort((a, b) => a.username.localeCompare(b.username));
}

/**
 * A subject key as { key, kind: 'all'|'agent'|'member', code, level, name,
 * nick, agentCode, loginId }, checked against the login's saved agents and members; an
 * unknown code is everyone. For everyone, code/level/name come from the login
 * once signed in (fetchReport).
 */
export async function subjectOf(loginId, key) {
  return (key && findSubject(await savedAgents(loginId), key)) || { key: '', kind: 'all', code: '', level: '', name: '', nick: '', agentCode: '', loginId };
}

function findSubject(list, key) {
  for (const a of list) {
    if (a.userCode === key) return { key, kind: 'agent', code: key, level: 'agent', name: a.username, nick: a.nickname, agentCode: key, loginId: a.loginId };
    const m = a.memberList.find((x) => x.userCode === key);
    if (m) return { key, kind: 'member', code: key, level: 'member', name: m.username, nick: m.nickname ?? '', agentCode: a.userCode, loginId: a.loginId };
  }
  return null;
}

/**
 * Whom a group follows, as a subject (never everyone under the login, even
 * before the lists are saved): its one member or agent, or, when there are
 * several, { key: 'g', kind: 'group', people: [subjects] }.
 */
export async function groupSubject(cfg) {
  const lists = new Map(await Promise.all([...new Set(cfg.people.map((p) => p.loginId))].map(async (id) => [id, await savedAgents(id)])));
  const found = cfg.people.map((p) => findSubject(lists.get(p.loginId), p.code)
    ?? { key: p.code, kind: p.kind, code: p.code, level: p.kind, name: p.name || p.code, nick: '', agentCode: p.agentCode, loginId: p.loginId });
  // A member who has since moved under a picked agent isn't counted twice.
  const people = found.filter((p) => p.kind === 'agent' || !found.some((a) => a.key === p.agentCode));
  return people.length === 1 ? people[0] : { key: 'g', kind: 'group', code: '', level: '', name: '', nick: '', agentCode: '', people };
}

/** '👥 ទាំងអស់ (login)' / '👥 3 នាក់: a, b, c' / '🧑‍💼 agent' / '👤 member' (usernames). */
export function subjectLabel(subject) {
  if (subject.kind === 'group') return `👥 ${subject.people.length} នាក់: ${peopleNames(subject.people)}`;
  if (subject.kind === 'all') return `👥 ទាំងអស់${subject.name ? ` (${subject.name})` : ''}`;
  // The username only, as on the Excel buttons (no nickname).
  return `${subject.kind === 'agent' ? '🧑‍💼' : '👤'} ${subject.name}`;
}

/** A subject key in button data: the code, 'a' for everyone, or 'g' for all of a group's people. */
export const subjectToken = (key) => key || 'a';
/** Back from button data: 'a' → '', digits → the code, anything else → undefined (the group's member). */
export const tokenSubject = (tok) => (tok === 'a' ? '' : /^\d{1,20}$/.test(tok ?? '') ? tok : undefined);

// ---------------------------------------------------------------- fetching
/**
 * The by-draw report URL for a day and subject (its user code and level: a
 * member, an agent, or the login itself for everyone); `send`: the 📤 សាង side.
 */
export function reportUrl(login, day, subject, send = false) {
  const q = new URLSearchParams({ filterByUserCode: subject.code ?? '', filterByReportType: 'ONE', filterByDate: day, filterByLevel: subject.level || 'agent' });
  if (send) q.set('isSend', 'true');
  return `${login.baseUrl}/${REPORT_PATH}?${q}`;
}

/**
 * Fetches a subject's by-draw report for a day with a login (getLogin with
 * secret; `request`: a session to share, else one is opened), and 📤 សាង when
 * the login has it on, and saves it. A failed fetch keeps the last good report. Returns the row, with
 * `who` (the subject, filled in from the login for everyone).
 */
export async function fetchReport(login, day, who, { request } = {}) {
  const row = { loginId: login.id, day, subject: who.key, ranAt: now(), ok: false, httpStatus: 0, body: '', error: null, body2: '', error2: null };
  const controller = request ? null : new AbortController();
  const timer = controller && setTimeout(() => controller.abort(), TIMEOUT_MS);
  request ??= openSession(login, controller.signal);
  const get = async (send) => {
    const res = await request(reportUrl(login, day, who, send));
    const text = await res.text();
    const body = (res.ok && compactLottery(text)) || text.slice(0, MAX_BODY);
    return { res, body, error: res.ok ? null : `HTTP ${res.status}${replyReason(body)}` };
  };
  try {
    if (who.kind === 'all' && !who.code) who = { ...who, ...(await loginUser(request)) };
    const first = await get(false);
    Object.assign(row, { httpStatus: first.res.status, ok: first.res.ok, body: first.body, error: first.error });
    if (row.ok && login.sendReport) {
      try {
        const second = await get(true);
        Object.assign(row, { body2: second.body, error2: second.error });
      } catch (e) {
        row.error2 = failure(e);
      }
    }
  } catch (e) {
    row.error = failure(e);
  } finally {
    if (timer) clearTimeout(timer);
  }
  await saveReport(row);
  return Object.assign(row, { who });
}

const failure = (e) => (e?.name === 'AbortError' ? `No answer in ${TIMEOUT_MS / 1000}s` : String(e?.message ?? e).slice(0, 300));

/**
 * Saves a fetched report: one row per login, day and subject, replaced; but a
 * failed fetch keeps the last good report.
 */
async function saveReport(row) {
  const saved = !row.ok && (await reportForDay(row.loginId, row.day, row.subject));
  if (!saved?.ok) {
    const { loginId: _l, day: _d, subject: _s, ...set } = row;
    await db.insert(drawReports).values(row)
      .onConflictDoUpdate({ target: [drawReports.loginId, drawReports.day, drawReports.subject], set })
      .run();
  }
}

/**
 * Every member's (or agent's: `level`) by-draw report for a day, in one call
 * (two with 📤 សាង): the report at that level under the login lists one row
 * per user and draw, named by username (lottery-services
 * AllDailyReportServiceV2), which is split here into one saved report per
 * user, in the shape a one-user call gives (memberBody). `people()`: the
 * login's users at that level [{ userCode, username }]; called again with
 * { refresh: true } when the reply has one with bets it doesn't know.
 * Returns { count (users saved), error, data (the first reply, parsed, or null) }.
 */
export async function fetchLevelReports(login, day, level, people, { request } = {}) {
  request ??= openSession(login);
  const get = async (send) => {
    const q = new URLSearchParams({ filterByReportType: 'ONE', filterByDate: day, filterByLevel: level });
    if (send) q.set('isSend', 'true');
    try {
      const res = await request(`${login.baseUrl}/${REPORT_PATH}?${q}`);
      const text = await res.text();
      if (!res.ok) return { status: res.status, error: `HTTP ${res.status}${replyReason(text.slice(0, MAX_BODY))}` };
      const data = JSON.parse(text);
      return Array.isArray(data?.data?.items) ? { status: res.status, data } : { status: res.status, error: 'Reply is not a lottery report' };
    } catch (e) {
      return { status: 0, error: failure(e) };
    }
  };
  const first = await get(false);
  const second = !first.error && login.sendReport ? await get(true) : null;
  let list = await people();
  const names = new Set(list.map((m) => m.username));
  const betting = (first.data?.data?.items ?? []).flatMap((it) => it?.upperLineSale?.items ?? []).map((r) => r.username);
  if (betting.some((u) => u && !names.has(u))) list = await people({ refresh: true });
  for (const m of list) {
    await saveReport({
      loginId: login.id, day, subject: m.userCode, ranAt: now(),
      ok: !first.error, httpStatus: first.status, body: first.data ? memberBody(first.data, m.username) : '', error: first.error ?? null,
      body2: second?.data ? memberBody(second.data, m.username) : '', error2: second?.error ?? null,
    });
  }
  return { count: list.length, error: first.error ?? null, data: first.data ?? null };
}

/** fetchLevelReports for every member under the login. */
export const fetchMemberReports = (login, day, members, opts) => fetchLevelReports(login, day, 'member', members, opts);

/**
 * One user's part of a member- or agent-level report reply, as the compact
 * JSON text a one-user call gives (compactLottery): per lottery, that user's draw
 * rows, and a summary that adds them up (checked against one-member replies:
 * the same draws and the same totals).
 */
export function memberBody(data, username) {
  const items = [];
  const totalAmounts = [];
  const sum = (rows, k) => rows.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  for (const it of data?.data?.items ?? []) {
    const u = it?.upperLineSale;
    const mine = (u?.items ?? []).filter((r) => r.username === username);
    if (!mine.length) continue;
    // Amounts add up; the user/company share is the member's, on every row.
    const summary = Object.fromEntries(SUMMARY_KEYS.map((k) => [k, k.endsWith('Share') ? mine[0][k] : sum(mine, k)]));
    items.push({ upperLineSale: { lotteryType: u.lotteryType, date: u.date, summary, items: mine.map((d) => pickKeys(d, DRAW_KEYS)) } });
    totalAmounts.push({ lotteryType: u.lotteryType, totalAmountKhr: sum(mine, 'betAmountKhr'), totalAmountUsd: sum(mine, 'betAmountUsd') });
  }
  return JSON.stringify({ data: { items, upperSummary: {}, underSummary: { totalAmounts } } });
}

/**
 * Several people's saved reports for a day added up, as one report row (never
 * saved): per lottery, each draw's amounts summed. `rows`: Map code → row.
 * Adds `parts` [{ who, row }] and `failed` (the people without a good report);
 * ok when at least one has one.
 */
export function combineReports(day, who, rows) {
  const parts = who.people.map((p) => ({ who: p, row: rows.get(p.key) }));
  const read = (row, field) => {
    try { return lotteriesOf(JSON.parse(row[field])); } catch { return null; }
  };
  const good = parts.filter(({ row }) => row?.ok && read(row, 'body'));
  const failed = parts.filter((p) => !good.includes(p));
  const add = (field) => {
    const types = new Map();
    for (const { row } of good) {
      for (const u of (row[field] && read(row, field)) || []) {
        const t = types.get(u.lotteryType) ?? { summary: {}, draws: new Map(), date: u.date };
        types.set(u.lotteryType, t);
        for (const k of SUMMARY_KEYS) {
          // The user/company split is one figure when everyone's is the same.
          if (k.endsWith('Share')) t.summary[k] = k in t.summary && t.summary[k] !== u.summary[k] ? '' : u.summary[k] ?? '';
          else t.summary[k] = (t.summary[k] ?? 0) + (Number(u.summary[k]) || 0);
        }
        for (const d of u.items) {
          const id = `${d.drawAtPP ?? d.drawAt}|${d.drawCode ?? ''}`;
          const sum = t.draws.get(id);
          if (!sum) t.draws.set(id, { ...d, betAmountKhr: betOf(d) });
          else for (const k of DRAW_KEYS) if (k.endsWith('Khr') || k.endsWith('KhrUser') || k.endsWith('KhrCompany')) sum[k] = (Number(sum[k]) || 0) + (Number(k === 'betAmountKhr' ? betOf(d) : d[k]) || 0);
        }
      }
    }
    const items = [...types].map(([lotteryType, t]) => ({ upperLineSale: { lotteryType, date: t.date, summary: t.summary, items: [...t.draws.values()] } }));
    // Bets already placed, for a day with no draw yet.
    const placed = new Map();
    for (const { row } of good) {
      let amounts = [];
      try { amounts = JSON.parse(row[field]).data.underSummary.totalAmounts; } catch { /* none */ }
      for (const a of amounts) {
        const t = placed.get(a.lotteryType) ?? { lotteryType: a.lotteryType, totalAmountKhr: 0, totalAmountUsd: 0 };
        t.totalAmountKhr += Number(a.totalAmountKhr) || 0;
        t.totalAmountUsd += Number(a.totalAmountUsd) || 0;
        placed.set(a.lotteryType, t);
      }
    }
    return JSON.stringify({ data: { items, upperSummary: {}, underSummary: { totalAmounts: [...placed.values()] } } });
  };
  return {
    day, subject: who.key, parts, failed, ok: good.length > 0,
    ranAt: good.length ? Math.min(...good.map(({ row }) => row.ranAt)) : 0, // as old as the oldest
    body: good.length ? add('body') : '',
    body2: good.some(({ row }) => row.body2) ? add('body2') : '',
    error: failed.find(({ row }) => row?.error)?.row.error ?? null,
  };
}

const betOf = (d) => Number(d.betAmountKhr ?? d.commissionKhr) || 0;

/**
 * combineReports for a day, fetching those not saved yet (`refresh`: all of
 * them): per login, one call for the members and one for the agents (each
 * again for 📤), however many there are.
 */
async function groupReport(day, who, { refresh = false } = {}) {
  let rows = refresh ? new Map() : await savedParts(day, who);
  const need = who.people.filter((p) => !rows.get(p.key)?.ok);
  if (need.length) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const gate = requestGate(); // the logins together, as they're often on one server
    try {
      await Promise.all(loginIdsOf(need).map(async (id) => {
        const login = await getLogin(id, { secret: true });
        if (!login) return; // its people count as failed
        const request = openSession(login, controller.signal, gate);
        for (const level of ['member', 'agent']) {
          const list = need.filter((p) => p.loginId === id && p.kind === level).map((p) => ({ userCode: p.code, username: p.name }));
          if (list.length) await fetchLevelReports(login, day, level, async () => list, { request });
        }
      }));
    } finally {
      clearTimeout(timer);
    }
    rows = await savedParts(day, who);
  }
  return combineReports(day, who, rows);
}

/** What groups see this feature called. */
export const REPORT_NAME = 'របាយការណ៍ឆ្នោត';

const riel = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');

/**
 * Phnom Penh 12-hour '4:30' (no AM/PM, no leading zero) from drawAtPP
 * ('2026-11-04 16:30:00') or drawAt (UTC ISO): as short as it gets, so a
 * phone's table keeps room for amounts in millions. The draws run from the morning to the evening, so the order of
 * the rows tells morning from afternoon.
 */
function drawTime(item) {
  let h;
  let m;
  const pp = /\d{4}-\d\d-\d\d[ T](\d\d):(\d\d)/.exec(item.drawAtPP ?? '');
  if (pp) [h, m] = [Number(pp[1]), pp[2]];
  else {
    const t = Date.parse(item.drawAt ?? '');
    if (Number.isNaN(t)) return '—';
    const d = new Date(t + OFFSET * 1000);
    [h, m] = [d.getUTCHours(), pad2(d.getUTCMinutes())];
  }
  return `${h % 12 || 12}:${m}`;
}

const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const SUMMARY_KEYS = ['commissionKhr', 'rewardAmountKhr', 'winLoseAmountKhr', 'winLoseAmountKhrUser', 'winLoseAmountKhrCompany', 'winLoseAmountUsd', 'userSendShare', 'companySendShare'];
const DRAW_KEYS = ['drawAtPP', 'drawAt', 'drawCode', 'betAmountKhr', 'commissionKhr', 'rewardAmountKhr', 'winLoseAmountKhr', 'winLoseAmountKhrUser', 'winLoseAmountKhrCompany'];

/**
 * A lottery daily report reply cut down to what formatLottery shows (~3 KB
 * instead of ~70 KB), as JSON text; null when the reply isn't that shape.
 */
export function compactLottery(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const body = data?.data;
  if (!body || !Array.isArray(body.items) || !('upperSummary' in body || 'underSummary' in body)) return null;
  return JSON.stringify({
    data: {
      items: body.items.map((it) => {
        const u = it?.upperLineSale;
        return u && {
          upperLineSale: {
            lotteryType: u.lotteryType,
            date: u.date,
            summary: pickKeys(u.summary, SUMMARY_KEYS),
            items: (u.items ?? []).map((d) => pickKeys(d, DRAW_KEYS)),
          },
        };
      }).filter(Boolean),
      upperSummary: {},
      underSummary: { totalAmounts: (body.underSummary?.totalAmounts ?? []).map((t) => pickKeys(t, ['lotteryType', 'totalAmountKhr', 'totalAmountUsd'])) },
    },
  });
}

/** The lottery report's lotteries with draws (upperLineSale), or null when the reply isn't that shape. */
function lotteriesOf(data) {
  const body = data?.data;
  if (!body || !Array.isArray(body.items) || !('upperSummary' in body || 'underSummary' in body)) return null;
  return body.items
    .map((it) => it?.upperLineSale)
    .filter((u) => u && u.summary && Array.isArray(u.items) && u.items.length);
}

/** Day totals in riel (and USD win/lose) over the lotteries. */
function lotteryTotals(lotteries) {
  const total = { bet: 0, reward: 0, wl: 0, user: 0, company: 0, usd: 0 };
  for (const { summary: s } of lotteries) {
    total.bet += Number(s.commissionKhr) || 0;
    total.reward += Number(s.rewardAmountKhr) || 0;
    total.wl += Number(s.winLoseAmountKhr) || 0;
    total.user += Number(s.winLoseAmountKhrUser) || 0;
    total.company += Number(s.winLoseAmountKhrCompany) || 0;
    total.usd += Number(s.winLoseAmountUsd) || 0;
  }
  return total;
}

/**
 * A saved snapshot's final result, for the day-before comparison: its win/lose
 * less 📤 សាង's user share (as the report's top line); null if it has none.
 */
export function snapshotWinLose(row) {
  if (!row?.ok) return null;
  try {
    const lotteries = lotteriesOf(JSON.parse(row.body));
    if (!lotteries?.length) return null;
    let send = null;
    try {
      send = row.body2 ? lotteriesOf(JSON.parse(row.body2)) : null;
    } catch {
      // not JSON: no 📤
    }
    return lotteryTotals(lotteries).wl - (send?.length ? lotteryTotals(send).user : 0);
  } catch {
    return null;
  }
}

/**
 * A saved report's day totals in riel ({ bet, reward, wl, user, company, usd }),
 * or null when it has none: today's live numbers, before the total reports
 * fill the day. `send`: the 📤 សាង side (body2) instead.
 */
export function snapshotTotals(row, { send = false } = {}) {
  if (!row?.ok) return null;
  try {
    const lotteries = lotteriesOf(JSON.parse(send ? row.body2 : row.body));
    return lotteries ? lotteryTotals(lotteries) : null;
  } catch {
    return null;
  }
}

/**
 * A report's top line: with 📤 សាង (`send`: its user share, e.g. 40%; null
 * when there's none), the final result, the normal win/lose less that share,
 * with how it adds up (៛283,700 − សាង 40% ៛10,800 = ៛272,900; a 📤 loss adds
 * instead); without, just the normal win/lose. `share`: the share's label.
 */
export function resultHead(doc, normal, send = null, share = '') {
  if (send === null) return doc.bold(profit(normal));
  const label = `សាង${share ? ` ${share}` : ''}`;
  return doc.bold(`💵 សរុបចុងក្រោយ · ${profit(normal - send)}`)
    .line(`៛${riel(normal)} ${send < 0 ? '+' : '−'} ${label} ៛${riel(Math.abs(send))}`);
}

/** '📈 ចំណេញ ៛158,500' (positive win/lose is the house's gain) or '📉 ខាត ៛6,600'. */
const profit = (wl) => (wl < 0 ? `📉 ខាត ៛${riel(-wl)}` : `📈 ចំណេញ ៛${riel(wl)}`);

/**
 * The lottery daily report (data.items[].upperLineSale with a summary and one
 * item per draw): the day's result on top (profit or loss, bet and payout,
 * the user/company split, and the change from the day before when `prevWl`
 * is known), then per lottery its result and, folded in an expandable quote, a
 * table of draws by Phnom Penh time; then the same for `data2` (the second
 * URL's reply) as 📤 សាង. Returns HTML, or null when the reply isn't that shape.
 */
function formatLottery(data, prevWl = null, data2 = null) {
  const lotteries = lotteriesOf(data);
  if (!lotteries) return null;
  const doc = new Doc();
  if (!lotteries.length) {
    // The report exists but no draw has a result yet (e.g. early in the day).
    const amounts = (data.data.underSummary?.totalAmounts ?? []).filter((t) => Number(t.totalAmountKhr) || Number(t.totalAmountUsd));
    doc.line('⏳ មិនទាន់មានលទ្ធផលឆ្នោតនៅឡើយ។');
    if (amounts.length) {
      doc.line('').bold('ចំនួនសរុប');
      for (const t of amounts) doc.line(`🎰 ${escape(t.lotteryType)}: ៛${riel(t.totalAmountKhr)}${Number(t.totalAmountUsd) ? ` · $${Number(t.totalAmountUsd).toFixed(2)}` : ''}`);
      if (amounts.length > 1) doc.bold(`💰 សរុប: ៛${riel(amounts.reduce((n, t) => n + (Number(t.totalAmountKhr) || 0), 0))}`);
    }
    return doc;
  }

  const total = lotteryTotals(lotteries);
  const share = lotteries[0].summary;
  // The second URL's reply (e.g. isSend=true), when it has draws.
  const second = lotteriesOf(data2);
  const t2 = second?.length ? lotteryTotals(second) : null;
  // On top: the final result (normal less 📤's user share, winLoseAmountKhrUser), or the normal one.
  resultHead(doc, total.wl, t2 && t2.user, second?.[0]?.summary.userSendShare ?? '');
  if (total.usd) doc.line(`💵 USD: $${total.usd.toFixed(2)}`);
  // Between two dividers: bet and payout, the user/company split, and the comparison with the day before.
  doc.rule().line(`🎫 ចាក់ ៛${riel(total.bet)} · 💸 សង ៛${riel(total.reward)}`);
  doc.line(`👤 ${escape(share.userSendShare ?? '')} ៛${riel(total.user)} · 🏢 ${escape(share.companySendShare ?? '')} ៛${riel(total.company)}`);
  if (prevWl) {
    // Final against final (both less 📤's user share; snapshotWinLose).
    const final = total.wl - (t2 ? t2.user : 0);
    const pct = Math.round(((final - prevWl) / Math.abs(prevWl)) * 100);
    doc.line(`ធៀបម្សិលមិញ (៛${riel(prevWl)}): ${pct > 0 ? '↗️ +' : pct < 0 ? '↘️ ' : '→ '}${pct}%`);
  }
  doc.rule();
  lotterySections(doc, lotteries);

  // 📤 សាង's own result and lotteries, below the main ones.
  if (t2) {
    const draws = second.reduce((n, u) => n + u.items.length, 0);
    doc.rule().bold(`📤 សាង · ${profit(t2.wl)}`).line(`🎫 ចាក់ ៛${riel(t2.bet)} · 💸 សង ៛${riel(t2.reward)} · ${draws} វេន`);
    lotterySections(doc, second);
  }
  return doc;
}

// A lottery's draws: Phnom Penh time, bet, payout, win/lose.
// The time column is kept narrow: times without AM/PM or a leading zero.
const DRAW_COLS = [col('ម៉ោង', 'Time', 6), col('ចាក់', 'Bet', 10), col('សង', 'Reward', 10), col('ចំណេញ', 'W/L', 10)];

/** Per lottery: its result, then its draws in a folded table. */
function lotterySections(doc, lotteries) {
  for (const u of lotteries) {
    const s = u.summary;
    const rows = [...u.items].sort((a, b) => String(a.drawAtPP ?? a.drawAt).localeCompare(String(b.drawAtPP ?? b.drawAt)));
    doc.line('')
      .line(`<b>🎰 ${escape(u.lotteryType)}</b> · ${rows.length} វេន · ${profit(Number(s.winLoseAmountKhr) || 0)}`)
      .table(DRAW_COLS, rows.map((it) => [drawTime(it), riel(it.betAmountKhr ?? it.commissionKhr), riel(it.rewardAmountKhr), riel(it.winLoseAmountKhr)]), {
        total: ['Total', riel(s.commissionKhr), riel(s.rewardAmountKhr), riel(s.winLoseAmountKhr)],
        fold: `ប្រចាំវេន (${rows.length})`,
      });
  }
}

const PEOPLE_COLS = [col('ឈ្មោះ', 'Name', 12), col('ចាក់', 'Bet', 10), col('សង', 'Reward', 10), col('ចុងក្រោយ', 'Final', 10)];

/** Each person's part of a report for several: [{ name, bet, reward, final }] (final: less 📤 សាង). */
export function peopleTable(doc, rows) {
  const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
  if (!rows.some((r) => r.bet || r.reward || r.final)) return;
  doc.rule().bold(`👥 តាមមនុស្សម្នាក់ៗ (${rows.length})`)
    .table(PEOPLE_COLS, rows.map((r) => [r.name, riel(r.bet), riel(r.reward), riel(r.final)]), {
      total: ['Total', riel(sum('bet')), riel(sum('reward')), riel(sum('final'))],
    });
}

/**
 * A saved report as a screen's { text, rich } (lib/rich.js): the title, the
 * group (or login) and whose, the lottery report (formatLottery), and when it
 * was fetched, as a time each reader sees relative to now.
 */
export function formatReport(group, row, prev = null, who = null) {
  const [y, m, d] = row.day.split('-');
  const doc = new Doc()
    .title(`📋 របាយការណ៍ប្រចាំថ្ងៃ · ${d}/${m}/${y}`)
    .line(who ? `<b>${escape(subjectLabel(who))}</b>` : `${group.icon ?? '🏪'} ${escape(group.name ?? group.tgId)}`)
    .line('');
  const foot = () => {
    if (row.ranAt) doc.line('').line(`<i>🕘 ទាញយក ${time(row.ranAt, formatTime(row.ranAt), 'r')}</i>`);
    return doc.out();
  };
  if (!row.ok) {
    doc.line(`⚠️ ${escape(row.error ?? 'Failed')}`);
    return foot();
  }
  let data;
  try {
    data = JSON.parse(row.body);
  } catch {
    data = null;
  }
  let data2 = null;
  try {
    data2 = row.body2 ? JSON.parse(row.body2) : null;
  } catch {
    // not JSON: nothing to add
  }
  const lottery = formatLottery(data, snapshotWinLose(prev), data2);
  if (lottery) {
    doc.add(lottery);
    if (row.parts) {
      peopleTable(doc, row.parts.filter((p) => !row.failed.includes(p)).map(({ who: p, row: one }) => {
        const t = snapshotTotals(one);
        return { name: p.name, bet: t.bet, reward: t.reward, final: snapshotWinLose(one) ?? 0 };
      }));
      if (row.failed.length) doc.line('').line(`⚠️ មិនរួមបញ្ចូល (ទាញមិនបាន): ${escape(peopleNames(row.failed.map((p) => p.who), 10))}`);
    }
    return foot();
  }
  let body;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    body = Object.entries(data).map(([k, v]) => `${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`).join('\n');
  } else if (data !== null) {
    body = JSON.stringify(data, null, 2);
  } else {
    body = row.body;
  }
  if (body.length > 3500) body = `${body.slice(0, 3500)}\n…`;
  doc.line(`<pre>${escape(body || '—')}</pre>`);
  return foot();
}

// style (Bot API 9.4): 'primary' (blue), 'success' (green) or 'danger' (red).
const btn = (text, callback_data, style) => ({ text, callback_data, ...(style ? { style } : {}) });
const dm = (key) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

/**
 * DRTYPE[_<who>]: the report type for a subject (the panel's own 📥, and a
 * group with several people, pick whose first): 📋 the by-draw report per
 * day, or 💰 totals for a day, a week or a month, each opening on today
 * (DRNOW / TOTNOW), where ◀ ▶ and 📅 pick another day or period. ⬅️ goes back
 * to whose (`canSwitch`) or the menu.
 */
export function typePicker(who, { canSwitch = false } = {}) {
  const w = `_${subjectToken(who.key)}`;
  return {
    text: `<b>📥 ${REPORT_NAME}</b>\n${escape(subjectLabel(who))}\nជ្រើសរើសប្រភេទរបាយការណ៍:`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        [btn('📋 របាយការណ៍ប្រចាំថ្ងៃ', `DRNOW${w}`, 'primary')],
        [btn('💰 របាយការណ៍សរុប', `TOTNOW${w}`, 'primary')],
        [btn('⬅️ ត្រឡប់ក្រោយ', canSwitch ? 'DRWHO' : 'BACK')],
      ],
    },
  };
}

/**
 * The 📥 day picker for a subject: today,
 * yesterday and five more days (a week per page, `page` weeks back), • on
 * days with a saved report. Buttons: DREP_<day>_<who>, DRWK_<page>_<who>,
 * TOT_<who>, and DRWHO when `canSwitch`.
 */
export async function dayPicker(who, page = 0, { canSwitch = false } = {}) {
  const tok = subjectToken(who.key);
  const now = today();
  const first = addDays(now, -7 * page);
  const days = Array.from({ length: 7 }, (_, i) => dayKey(addDays(first, -i)));
  const saved = await reportDays(days.at(-1), days[0], who);
  const label = (key, i) => {
    const mark = saved.has(key) ? ' •' : '';
    if (page === 0 && i === 0) return `ថ្ងៃនេះ${mark}`;
    if (page === 0 && i === 1) return `ម្សិលមិញ${mark}`;
    return `${dm(key)}${mark}`;
  };
  const buttons = days.map((key, i) => btn(label(key, i), `DREP_${key}_${tok}`));
  const rows = [buttons.slice(0, 2), buttons.slice(2, 5), buttons.slice(5, 7)];
  rows.push([btn('◀ សប្ដាហ៍មុន', `DRWK_${page + 1}_${tok}`), ...(page > 0 ? [btn('សប្ដាហ៍ក្រោយ ▶', `DRWK_${page - 1}_${tok}`)] : [])]);
  if (canSwitch) rows.push([btn('🔀 ប្តូរអ្នក (សមាជិក / ភ្នាក់ងារ)', 'DRWHO')]);
  rows.push([btn('⬅️ ត្រឡប់ក្រោយ', `DRTYPE_${tok}`)]);
  return {
    text: `<b>📥 ${REPORT_NAME}</b>\n${escape(subjectLabel(who))}\nជ្រើសរើសថ្ងៃ (• មានរបាយការណ៍រួច):`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: rows },
  };
}

const MAX_PICK = 60;

/**
 * Pick whose numbers to see (super admins, private panel): everyone, each
 * agent and each member under the login.
 * `target(tok)` is the button data for a choice; `back` the button data to go
 * back to.
 */
export async function subjectPicker(cfg, { target, back, title = `📥 ${REPORT_NAME}`, note = '' }) {
  const list = await savedAgents(cfg.loginId);
  const rows = [[btn('👥 ទាំងអស់', target('a'))]];
  let shown = 0;
  for (const a of list) {
    rows.push([btn(`🧑‍💼 ${a.username}`, target(a.userCode))]);
    const members = [...a.memberList].sort((x, y) => x.username.localeCompare(y.username));
    for (let i = 0; i < members.length && shown < MAX_PICK; i += 2) {
      rows.push(members.slice(i, i + 2).map((m) => btn(`👤 ${m.username}`, target(m.userCode))));
      shown += 2;
    }
  }
  rows.push([btn('🔄 ទាញបញ្ជីថ្មី', 'WHOSYNC'), btn('⬅️ ត្រឡប់ក្រោយ', back)]);
  const total = list.reduce((n, a) => n + a.memberList.length, 0);
  return {
    text: `<b>${title}</b>\nមើលរបស់អ្នកណា?${total > MAX_PICK ? `\n(បង្ហាញ ${MAX_PICK}/${total} នាក់)` : ''}${list.length ? '' : '\nមិនទាន់មានបញ្ជីភ្នាក់ងារ — ចុច «🔄 ទាញបញ្ជីថ្មី»។'}${note}`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: rows },
  };
}

/** Pick whose numbers to see in a group that follows several people: all of them together, or one. */
export function groupPicker(who, { target, back }) {
  const buttons = who.people.map((p) => btn(subjectLabel(p), target(p.key)));
  const rows = [[btn(`👥 សរុបទាំង ${who.people.length} នាក់`, target('g'), 'primary')]];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([btn('⬅️ ត្រឡប់ក្រោយ', back)]);
  return { text: `<b>📥 ${REPORT_NAME}</b>\nមើលរបស់អ្នកណា?`, parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } };
}

/**
 * One day's report for a subject: the saved one, or (none saved yet, or
 * `refresh`) fetched now with its login and saved. Buttons:
 * previous/next day, refresh (DREP!_<day>_<who>), other day, 🔀 when
 * `canSwitch`, BACK.
 */
export async function dayReportScreen(group, who, day, { refresh = false, canSwitch = false } = {}) {
  const todayKey = dayKey(today());
  if (!parseDayKey(day) || day > todayKey) day = todayKey;
  const tok = subjectToken(who.key);
  const many = who.kind === 'group';
  let row = refresh ? null : await savedReport(day, who, { whole: true });
  if (!row) {
    const login = many ? null : await getLogin(who.loginId, { secret: true });
    if (!many && !login) return { text: '⚠️ Login របស់ក្រុមនេះត្រូវបានលុប។', reply_markup: { inline_keyboard: [[btn('⬅️ ត្រឡប់ក្រោយ', 'BACK')]] } };
    row = many ? await groupReport(day, who, { refresh }) : await fetchReport(login, day, who);
    who = row.who ?? who;
  }
  const d = parseDayKey(day);
  const prev = dayKey(addDays(d, -1));
  const next = dayKey(addDays(d, 1));
  const nav = [btn(`◀ ${dm(prev)}`, `DREP_${prev}_${tok}`)];
  if (next <= todayKey) nav.push(btn(`${dm(next)} ▶`, `DREP_${next}_${tok}`));
  return {
    ...formatReport(group, row, await savedReport(prev, who, { whole: true }), who),
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [
        nav,
        [btn('🔄 ទាញថ្មី', `DREP!_${day}_${tok}`, 'success'), btn('📅 ថ្ងៃផ្សេង', `DRWK_0_${tok}`)],
        canSwitch ? [btn('🔀 ប្តូរអ្នក', `DRWHO_${day}`), btn('⬅️ ត្រឡប់ក្រោយ', `DRTYPE_${tok}`)] : [btn('⬅️ ត្រឡប់ក្រោយ', `DRTYPE_${tok}`)],
      ],
    },
  };
}

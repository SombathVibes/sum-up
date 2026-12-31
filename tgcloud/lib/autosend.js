// 📤 Auto-send: at a group's chosen time each day the bot posts today's report
// for the agents picked for it — the 🖼 album (day sheet + member report) and/or
// the month's 📊 Excel (today so far included) — into the group (the cron, every minute: runAutoSends).
// Set in the Mini App (the group's ⚙️ settings) by a super admin or a manager
// of the group with their own login. Each agent is sent on its own, one a
// minute, so many agents don't press the lottery server at once; one that fails
// (a busy server, 503) is tried again a few minutes later, and only what still
// fails in the end goes to whoever set it up, privately.

import { api, db, InputFile, renderImages } from 'sdk';
import { and, eq, lte, ne } from 'sdk/db';
import { groupAutoSend } from '../schema.js';
import { agentDayImages, callBudget, getAgent, sendAgentExcel } from './agents.js';
import { dailyConfig } from './daily.js';
import { addDays, dayKey, now, parseDayKey, today } from './dates.js';
import { getLogin, nowHHMM } from './logins.js';
import { getGroupById, getSetting, hasActiveSubscription, setSetting } from './store.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_AGENTS = 10;
const RETRY_MIN = [2, 5, 10, 20]; // minutes before trying an agent again, after each failure
const STUCK_S = 180; // a send that didn't report back by then was cut off
// Failures that trying again won't fix (a wrong password must not be repeated).
const FINAL = /forbidden|chat not found|bot was |template|Login failed: HTTP 4(?!29)|No lottery login/i;
export const AUTO_DEFAULTS = { enabled: false, time: '21:00', agentIds: [], sendImage: true, sendExcel: false, alertAmount: 0, setBy: 0 };

const parseIds = (text) => {
  try {
    const ids = JSON.parse(text || '[]');
    return Array.isArray(ids) ? ids.map(Number).filter(Number.isSafeInteger) : [];
  } catch {
    return [];
  }
};

/** A group's auto-send settings (defaults when never set). */
export async function autoSendConfig(groupId) {
  const r = await db.select().from(groupAutoSend).where(eq(groupAutoSend.groupId, groupId)).get();
  if (!r) return { ...AUTO_DEFAULTS };
  return { enabled: !!r.enabled, time: r.time, agentIds: parseIds(r.agentIds), sendImage: !!r.sendImage, sendExcel: !!r.sendExcel, alertAmount: r.alertAmount, setBy: r.setBy };
}

/** Checks new settings; `agentIds` must be among `allowed` (the agents under the group's logins). { values } or { error }. */
export function checkAutoSend(input, allowed) {
  const enabled = input.enabled === true;
  const time = String(input.time ?? '');
  if (!TIME.test(time)) return { error: 'time' };
  const ids = [...new Set((Array.isArray(input.agentIds) ? input.agentIds : []).map(Number))];
  if (ids.length > MAX_AGENTS || !ids.every((id) => allowed.has(id))) return { error: 'agents' };
  const sendImage = input.sendImage !== false;
  const sendExcel = input.sendExcel === true;
  if (enabled && (!ids.length || (!sendImage && !sendExcel))) return { error: enabled && !ids.length ? 'agents' : 'what' };
  const alertAmount = Math.round(Number(input.alertAmount) || 0);
  if (alertAmount < 0 || alertAmount > 1e12) return { error: 'alert' };
  return { values: { enabled, time, agentIds: ids, sendImage, sendExcel, alertAmount } };
}

/** Saves them; `setBy` (who saved) gets the alerts and the failures. */
export async function saveAutoSend(groupId, values, setBy) {
  const row = { ...values, agentIds: JSON.stringify(values.agentIds), setBy };
  await db.insert(groupAutoSend).values({ groupId, ...row })
    .onConflictDoUpdate({ target: groupAutoSend.groupId, set: row })
    .run();
}

/** Tells whoever set it up what went wrong (never throws). */
async function tell(userId, text) {
  if (!userId) return;
  await api.sendMessage({ chat_id: userId, text: text.slice(0, 4000) }).catch((e) => console.error('auto-send notice', userId, e?.message ?? e));
}

/** One agent's `day` into a chat: the 🖼 album and/or its month's 📊 Excel. Returns problems ([] when all went); onProgress({ done, total }): days still to fetch first; withToday: the Excel takes today so far too; strict: rather a problem than an older copy of today; budget: callBudget; onSend(kind) / onSent(kind): just before and after 'image' / 'excel' goes out. */
export async function sendAgent(login, agent, chatId, day, { sendImage, sendExcel, groupId, withToday, strict, budget, onProgress, onSend, onSent }) {
  const problems = [];
  if (sendImage) {
    try {
      const img = await agentDayImages(login, agent, day, renderImages, { refresh: true, strict, budget });
      if (img.progress) onProgress?.(img.progress);
      if (img.text) problems.push(`🖼 ${agent.username}: ${img.text}`);
      else {
        const media = img.images.map((im, i) => ({ type: 'photo', media: im.fileId ?? `attach://p${i}`, ...(i === 0 ? { caption: img.caption } : {}) }));
        const files = Object.fromEntries(img.images.map((im, i) => [`p${i}`, im.fileId ? undefined : new InputFile(im.bytes, `${agent.username}-${day}-${i + 1}.png`, { type: 'image/png' })]));
        await onSend?.('image');
        const sent = await api.sendMediaGroup({ chat_id: chatId, media, ...files });
        await onSent?.('image');
        await Promise.all(sent.map((m, i) => !img.images[i].fileId && m.photo && img.images[i].remember(m.photo.at(-1).file_id))).catch((e) => console.error('remember images', e?.message ?? e)); // they're out all the same
      }
    } catch (e) {
      problems.push(`🖼 ${agent.username}: ${String(e.message ?? e).slice(0, 200)}`);
    }
  }
  if (sendExcel) {
    try {
      const screen = await sendAgentExcel(login, agent, day.slice(0, 7), chatId, api, InputFile, true, { groupId, withToday, budget, onSend: () => onSend?.('excel') });
      if (screen.text.startsWith('✅')) await onSent?.('excel');
      if (screen.progress) onProgress?.(screen.progress);
      if (!screen.text.startsWith('✅')) problems.push(`📊 ${agent.username}: ${screen.text}`);
      else if (screen.cloudError) problems.push(`☁️ ${agent.username}: ${screen.cloudError}`);
    } catch (e) {
      problems.push(`📊 ${agent.username}: ${String(e.message ?? e).slice(0, 200)}`);
    }
  }
  return problems;
}

const stateKey = (groupId) => `autosend:${groupId}`;

/**
 * Where a group's auto-send for `day` stands: { day, agents: { [agent id]:
 * { sent: ['image' | 'excel'], tries, at (not before, unix s), got (days fetched
 * so far), started (unix s, while it runs), out (the kind being posted), over,
 * problems } } }.
 */
async function loadState(groupId, day) {
  let state = null;
  try {
    state = JSON.parse((await getSetting(stateKey(groupId))) ?? 'null');
  } catch {
    // broken: start over
  }
  return state?.day === day ? state : { day, agents: {} };
}

/** All done for the day: marked first, then the problems told, so they're told once. */
async function finish(row, day, problems) {
  await db.update(groupAutoSend).set({ sentDay: day }).where(eq(groupAutoSend.groupId, row.groupId)).run();
  if (problems.length) await tell(row.setBy, `⚠️ 📤 ផ្ញើស្វ័យប្រវត្តិ (${day}):\n${problems.join('\n')}`);
}

/**
 * The next agent of one group's auto-send for `day`: what of its 🖼 / 📊 hasn't
 * gone yet. What failed is due again after RETRY_MIN; days still to fetch, on
 * the next minute. Returns 'idle' (nothing due now), 'sent' (one agent tried)
 * or 'finished'.
 */
async function sendNext(row, day) {
  const group = await getGroupById(row.groupId);
  const name = group?.name ?? String(group?.tgId);
  const stop = async (problems) => { await finish(row, day, problems); return 'finished'; };
  if (!group || group.status !== 'active') return stop([]);
  if (!(await hasActiveSubscription(group))) return stop([`🏪 ${name}: ការជាវផុតកំណត់ — មិនបានផ្ញើ។`]);
  const cfg = await dailyConfig(group.id);
  if (!cfg.loginId) return stop([`🏪 ${name}: មិនមាន Login ឆ្នោត — មិនបានផ្ញើ។`]);

  const state = await loadState(group.id, day);
  const save = () => setSetting(stateKey(group.id), JSON.stringify(state));
  const ids = parseIds(row.agentIds);
  const list = ids.map((id) => (state.agents[id] ??= { sent: [], tries: 0, at: 0, got: null, started: 0, out: null, over: false, problems: [] }));
  const wrapUp = () => stop(list.flatMap((a) => a.problems).map((p) => `🏪 ${name} · ${p}`));
  for (const [i, a] of list.entries()) {
    if (!a.started) continue;
    if (now() - a.started < STUCK_S) return 'idle'; // the last minute's run is still at it
    // The run was cut off (Cloudflare's limits). Before its file went out: tried
    // again. While it was going out: perhaps it's there, so not sent again, but said.
    if (!a.out && a.tries < RETRY_MIN.length) {
      Object.assign(a, { started: 0, tries: a.tries + 1 });
      console.warn(`auto-send ${group.id} agent #${ids[i]}: cut off, trying again`);
      continue;
    }
    const agent = await getAgent(ids[i]);
    Object.assign(a, { out: null, started: 0, over: true, problems: [`${agent?.username ?? `#${ids[i]}`}: ការផ្ញើត្រូវបានកាត់ផ្ដាច់ — សូមពិនិត្យមើលក្នុងក្រុម។`] });
  }

  const next = list.findIndex((a) => !a.over && a.at <= now());
  if (next < 0) {
    if (list.every((a) => a.over)) return wrapUp();
    return 'idle';
  }
  const a = list[next];
  const agent = await getAgent(ids[next]);
  const login = cfg.loginIds.includes(agent?.loginId) ? await getLogin(agent.loginId, { secret: true }) : null;
  if (!login) {
    Object.assign(a, { over: true, problems: [`ភ្នាក់ងារ #${ids[next]} មិននៅក្រោម Login របស់ក្រុមនេះទៀតទេ។`] });
  } else {
    a.started = now();
    await save(); // first, so a slow run never sends twice
    const last = a.tries >= RETRY_MIN.length;
    const want = { image: row.sendImage && !a.sent.includes('image'), excel: row.sendExcel && !a.sent.includes('excel') };
    let got = null;
    const problems = await sendAgent(login, agent, group.tgId, day, {
      sendImage: want.image,
      sendExcel: want.excel,
      groupId: group.id,
      // The last try goes with what there is, rather than not at all.
      withToday: day === dayKey(today()) && (last || 'must'),
      strict: !last,
      budget: callBudget(8), // the rest of the run's requests sign in and send the files
      onProgress: (p) => { got = Math.max(got ?? 0, p.done); },
      onSend: (kind) => { a.out = kind; return save(); },
      onSent: (kind) => { a.out = null; a.sent.push(kind); return save(); },
    });
    a.started = 0;
    a.out = null;
    const failed = { image: problems.some((p) => p.startsWith('🖼')), excel: problems.some((p) => p.startsWith('📊')) };
    // ☁️: the file came, only its Google Drive copy failed.
    const cloud = [...a.problems, ...problems].filter((p) => p.startsWith('☁️'));
    a.problems = [...new Set([...cloud, ...problems])];
    if (!failed.image && !failed.excel) a.over = true;
    else if (got > (a.got ?? 0)) a.at = 0; // getting there: on with it
    else if (last || problems.some((p) => FINAL.test(p))) a.over = true;
    else {
      a.at = now() + RETRY_MIN[a.tries] * 60;
      a.tries += 1;
      console.warn(`auto-send ${group.id} ${agent.username}: try ${a.tries} failed, again in ${RETRY_MIN[a.tries - 1]} min — ${problems.join(' · ')}`);
    }
    a.got = got === null ? a.got : Math.max(got, a.got ?? 0);
  }
  await save();
  return list.every((x) => x.over) ? wrapUp() : 'sent';
}

/**
 * The cron: every group whose time has come today and isn't done yet (a missed
 * minute catches up later the same day), and those begun late yesterday.
 * `limit`: at most so many agents this time (the others on the next minutes),
 * as a Worker run has few requests. A group waiting to try again doesn't hold
 * up the others. Returns how many agents were tried.
 */
export async function runAutoSends({ limit = Infinity } = {}) {
  const day = dayKey(today());
  const hhmm = nowHHMM();
  const due = (await db.select().from(groupAutoSend)
    .where(and(eq(groupAutoSend.enabled, true), ne(groupAutoSend.sentDay, day), lte(groupAutoSend.time, hhmm)))
    .all()).map((row) => ({ row, day }));
  if (hhmm < '01:00') {
    const before = dayKey(addDays(parseDayKey(day), -1));
    const open = await db.select().from(groupAutoSend).where(and(eq(groupAutoSend.enabled, true), ne(groupAutoSend.sentDay, before))).all();
    for (const row of open) {
      if (row.sentDay !== day && Object.keys((await loadState(row.groupId, before)).agents).length) due.unshift({ row, day: before });
    }
  }
  let tried = 0;
  for (const { row, day: d } of due) {
    try {
      for (let r = 'sent'; r === 'sent' && tried < limit;) {
        r = await sendNext(row, d);
        if (r !== 'idle') tried += 1;
      }
    } catch (e) {
      console.error('auto-send', row.groupId, e?.stack ?? e);
    }
  }
  return tried;
}

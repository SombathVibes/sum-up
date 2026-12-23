// 📤 The bank report by itself: every day at the group's time (21:00 unless
// changed in the Mini App) the bot posts today's 📋 report into each group a
// super admin switched it on for (/sync → 📤 or the Mini App; off by default).
// Payments are caught up through the sync helper first. One group failing
// doesn't stop the others; what failed goes privately to whoever switched it on.
// (The lottery report has its own auto-send: lib/autosend.js.)

import { api, db } from 'sdk';
import { and, eq, gt, lte, ne, or } from 'sdk/db';
import { groups } from '../schema.js';
import { addDays, dayKey, dayRange, today } from './dates.js';
import { nowHHMM } from './logins.js';
import { dayTable } from './report.js';
import { hasActiveSubscription, totalsByBot } from './store.js';
import { syncNew } from './sync.js';
import { sendScreen } from './telegram.js';

// Groups per cron run (a Worker run has a limit on calls); the rest go a minute later.
const PER_RUN = 5;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 'HH:MM', or null. */
export const bankTime = (value) => (TIME.test(String(value)) ? String(value) : null);

/**
 * Switches it on (by `userId`, who gets the failures) or off (0), at `time`
 * ('HH:MM' Phnom Penh). The next report is always the next time the clock
 * shows `time`: later today (even if today's already went at an earlier time),
 * or tomorrow. Returns true when that's today.
 */
export async function setBankAuto(groupId, userId, time) {
  const isToday = nowHHMM() < time;
  await db.update(groups).set({ bankAutoBy: userId, bankAutoTime: time, bankAutoDay: isToday ? '' : dayKey(today()) })
    .where(eq(groups.id, groupId)).run();
  return isToday;
}

async function tell(userId, text) {
  await api.sendMessage({ chat_id: userId, text: text.slice(0, 4000) }).catch((e) => console.error('bank auto notice', userId, e?.message ?? e));
}

/** Today's report into one group; tells who switched it on if something went wrong. */
async function sendBankDay(group, day) {
  const problem = (text) => tell(group.bankAutoBy, `⚠️ 📤 របាយការណ៍ធនាគារ ${dayKey(day)} · 🏪 ${group.name ?? group.tgId}\n${text}`);
  try {
    if (!(await hasActiveSubscription(group))) return false; // the group gets its own renewal reminders
    try {
      await syncNew(group);
    } catch (e) {
      console.error('bank auto sync', group.id, e?.message ?? e);
      await problem(`Sync មិនបាន — របាយការណ៍អាចខ្វះប្រតិបត្តិការ: ${String(e?.message ?? e).slice(0, 300)}`);
    }
    const [rows, yesterday, lastWeek] = await Promise.all(
      [day, addDays(day, -1), addDays(day, -7)].map((d) => totalsByBot(group.id, dayRange(d))),
    );
    await sendScreen(group.tgId, { ...dayTable(day, rows, { auto: true }, { yesterday, lastWeek }), parse_mode: 'HTML' });
    return true;
  } catch (e) {
    console.error('bank auto', group.id, e?.stack ?? e);
    await problem(`មិនបានផ្ញើ: ${String(e?.message ?? e).slice(0, 300)}`);
    return false;
  }
}

/**
 * The cron: the groups whose time has come and not sent yet today. They're all marked
 * before the first is sent, so an overlapping run never sends one twice.
 * Returns how many went.
 */
export async function runBankAuto() {
  const day = today();
  const key = dayKey(day);
  const due = await db.select().from(groups)
    .where(and(eq(groups.status, 'active'), gt(groups.bankAutoBy, 0), ne(groups.bankAutoDay, key), lte(groups.bankAutoTime, nowHHMM()))).limit(PER_RUN).all();
  if (!due.length) return 0;
  await db.update(groups).set({ bankAutoDay: key }).where(or(...due.map((g) => eq(groups.id, g.id)))).run();
  let sent = 0;
  for (const group of due) if (await sendBankDay(group, day)) sent += 1;
  return sent;
}

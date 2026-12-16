// 📤 The bank report by itself: at 21:00 the bot posts today's 📋 report into
// each group a super admin switched it on for (/sync → 📤; off by default).
// Payments are caught up through the sync helper first. One group failing
// doesn't stop the others; what failed goes privately to whoever switched it on.
// (The lottery report has its own auto-send: lib/autosend.js.)

import { api, db } from 'sdk';
import { and, eq, gt, ne, or } from 'sdk/db';
import { groups } from '../schema.js';
import { addDays, dayKey, dayRange, today } from './dates.js';
import { nowHHMM } from './logins.js';
import { dayTable } from './report.js';
import { hasActiveSubscription, totalsByBot } from './store.js';
import { syncNew } from './sync.js';
import { sendScreen } from './telegram.js';

export const BANK_AUTO_TIME = '21:00';
// Groups per cron run (a Worker run has a limit on calls); the rest go a minute later.
const PER_RUN = 5;

/**
 * Switches it on (by `userId`, who gets the failures) or off (0). Switched on
 * after 21:00 it starts tomorrow. Returns true when today's is still to come.
 */
export async function setBankAuto(groupId, userId) {
  const late = nowHHMM() >= BANK_AUTO_TIME;
  await db.update(groups).set({ bankAutoBy: userId, ...(userId && late ? { bankAutoDay: dayKey(today()) } : {}) })
    .where(eq(groups.id, groupId)).run();
  return !late;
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
 * The cron: from 21:00, the groups not sent yet today. They're all marked
 * before the first is sent, so an overlapping run never sends one twice.
 * Returns how many went.
 */
export async function runBankAuto() {
  if (nowHHMM() < BANK_AUTO_TIME) return 0;
  const day = today();
  const key = dayKey(day);
  const due = await db.select().from(groups)
    .where(and(gt(groups.bankAutoBy, 0), ne(groups.bankAutoDay, key))).limit(PER_RUN).all();
  if (!due.length) return 0;
  await db.update(groups).set({ bankAutoDay: key }).where(or(...due.map((g) => eq(groups.id, g.id)))).run();
  let sent = 0;
  for (const group of due) if (await sendBankDay(group, day)) sent += 1;
  return sent;
}

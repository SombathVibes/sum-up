// A group that follows several lottery members and agents: its settings, the
// by-draw report and totals added up, one person at a time, and who may be
// looked at. In-memory database, fake Telegram and lottery API.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { AGENTS, calls, down, lottery, tokenFor } from './fakelottery.js';

const root = new URL('../', import.meta.url);
const SDK = { sdk: 'dev/sdk/index.js', 'sdk/db': 'dev/sdk/db.js' };
const url = (p) => new URL(p, root).href;
// The code's sdk, drawing pictures as one byte each (they're made on Cloudflare only).
const DRAWS = `data:text/javascript,${encodeURIComponent(`export * from '${url(SDK.sdk)}'; export const renderImages = async (list) => list.map(() => new Uint8Array(1));`)}`;
registerHooks({ resolve: (s, c, n) => (SDK[s] ? { url: s === 'sdk' ? DRAWS : url(SDK[s]), shortCircuit: true } : n(s, c)) });
process.env.BOT_TOKEN = 'test';
const im = (p) => import(url(p));

const NOW = Date.parse('2026-12-16T20:00:00+07:00');
const started = performance.now();
let skipped = 0; // ms the test has let pass
Date.now = () => NOW + skipped + Math.floor(performance.now() - started);
// Pauses between requests and before asking again, 50 times shorter; the clock
// moves on as if they had been waited out.
const { setTimeout: realTimeout } = globalThis;
globalThis.setTimeout = (fn, ms, ...args) => {
  const due = Date.now() + ms;
  return realTimeout(() => { skipped += Math.max(0, due - Date.now()); fn(...args); }, ms / 50);
};
const TODAY = '2026-12-16';
const PAST = '2026-12-15';

const sent = [];
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://lotto.test/')) return lottery(url, init);
  const method = String(url).split('/').at(-1);
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body instanceof FormData ? Object.fromEntries(init.body) : {};
  if (method === 'sendMediaGroup') {
    sent.push(body);
    return down.has('chat') ? Response.json({ ok: false, error_code: 403, description: 'Forbidden: bot was kicked' }, { status: 403 }) : Response.json({ ok: true, result: [1, 2].map((i) => ({ message_id: i, photo: [{ file_id: `f${i}` }] })) });
  }
  if (/^(send|editMessageText)/.test(method)) sent.push(body);
  return Response.json({ ok: true, result: method === 'getMe' ? { id: 99, username: 'b' } : { message_id: 1 } });
};

const { open } = await im(SDK['sdk/db']);
const schema = await im('tgcloud/schema.js');
open(':memory:', schema);
const { db } = await im(SDK.sdk);
const daily = await im('tgcloud/lib/daily.js');
const { callBudget, collectDays, collectMonth, getAgent, loginsOverview, memberOptions, subjectTotals } = await im('tgcloud/lib/agents.js');
const { lotteryRange } = await im('tgcloud/lib/lotterysum.js');
const { getLogin } = await im('tgcloud/lib/logins.js');
const { runDue, runLogin } = await im('tgcloud/lib/schedule.js');
const { getGroup, upsertGroup } = await im('tgcloud/lib/store.js');
const { ADMIN_IDS } = await im('tgcloud/lib/config.js');
const onCallback = (await im('tgcloud/handlers/callback_query.js')).default;
const groupLottery = (await im('tgcloud/endpoints/groupLottery.js')).default;
const dailySave = (await im('tgcloud/endpoints/dailySave.js')).default;
const ctx = { initData: { user: { id: ADMIN_IDS[0], first_name: 'Boss' } } };

await upsertGroup(-1, 'G');
const g = await getGroup(-1);
await db.update(schema.groups).set({ lifetime: true }).run();
await db.insert(schema.lotteryLogins).values({ username: 'demo', password: 'x', baseUrl: 'https://lotto.test/api', token: 't' }).run();
for (const a of AGENTS) await db.insert(schema.agents).values({ loginId: 1, userCode: a.code, username: a.name, members: JSON.stringify(a.members.map(([userCode, username]) => ({ userCode, username, nickname: '' }))) }).run();
const login = await getLogin(1, { secret: true });

const member = (code, agentCode, name = '', loginId = 1) => ({ kind: 'member', code, name, agentCode, loginId });
const agent = (code, name = '', loginId = 1) => ({ kind: 'agent', code, name, agentCode: code, loginId });
const check = (people, more) => daily.checkDaily({ enabled: true, loginId: 1, people, ...more });

// Settings: checked, no one twice, a picked agent takes in its members.
assert.equal(check([]).error, 'member');
assert.equal(check([member('x', '100')]).error, 'member');
assert.equal(check([member('11', '100', '', 0)]).error, 'member');
assert.equal(check(Array.from({ length: 31 }, (_, i) => member(String(i), '9'))).error, 'people');
assert.deepEqual(check([member('11', '100'), agent('100'), member('21', '200'), member('21', '200')]).values.people.map((p) => p.code), ['100', '21']);
assert.deepEqual(daily.checkDaily({ enabled: false, loginId: 1, people: [] }).values, { enabled: false, loginId: 0, loginIds: [], people: [] });

// A group saved before there could be several keeps its one member.
await db.insert(schema.groupLotterySettings).values({ groupId: g.id, enabled: true, loginId: 1, memberCode: '11', memberName: 'memA1', agentCode: '100' }).run();
let cfg = await daily.dailyConfig(g.id);
assert.deepEqual(cfg.people, [member('11', '100', 'memA1')]);
let who = await daily.groupSubject(cfg);
assert.deepEqual([who.kind, who.key], ['member', '11']);

// Saved through the Mini App: a member and an agent (43 = members 21 + 22).
await dailySave({ groupId: -1, config: { enabled: true, loginId: 1, people: [member('11', '100', 'memA1'), agent('200', 'agentB')] } }, ctx);
cfg = await daily.dailyConfig(g.id);
who = await daily.groupSubject(cfg);
assert.deepEqual([who.key, who.people.map((p) => [p.kind, p.name])], ['g', [['member', 'memA1'], ['agent', 'agentB']]]);
assert.equal(daily.subjectLabel(who), '👥 2 នាក់: memA1, agentB');
const C = 11 + 43;

// Totals: together and each one's part.
const t = await subjectTotals(who, [PAST]);
assert.deepEqual([t.report.commissionKhr, t.report.winLoseAmountKhr, t.send.winLoseAmountKhr], [2000 * C, 1800 * C, 80 * C]);
assert.deepEqual(t.people.map((p) => p.report.commissionKhr), [2000 * 11, 2000 * 43]);
// Someone whose agent is gone: an error with the name, not a short total.
await assert.rejects(subjectTotals({ ...who, people: [...who.people, { kind: 'member', key: '9', code: '9', name: 'lost', agentCode: '900', loginId: 1 }] }, [PAST]), /lost/);

// The by-draw report: fetched in one call per level (and 📤), then read back.
calls.length = 0;
const screen = await daily.dayReportScreen(g, who, TODAY, { canSwitch: true });
assert.equal(calls.filter((c) => c.startsWith('report/daily-report')).length, 4);
const riel = (n) => n.toLocaleString('en-US');
for (const text of [`៛${riel(1720 * C)}`, `ចាក់ ៛${riel(2000 * C)}`, 'memA1', 'agentB', riel(1720 * 11), riel(1720 * 43), '👤 40%']) assert.ok(screen.text.includes(text), text);
assert.equal((screen.text.match(/4:30/g) ?? []).length, 2); // draws merged: one row each for the report and 📤
calls.length = 0;
await daily.dayReportScreen(g, who, TODAY);
assert.equal(calls.length, 0);
assert.deepEqual([...await daily.reportDays(PAST, TODAY, who)], [TODAY]);

// Today in the Mini App card: live by-draw numbers, the parts adding up to the total.
const live = await lotteryRange(who, [PAST, TODAY]);
assert.equal(live.final, 2 * 1720 * C);
assert.deepEqual(live.people.map((p) => p.final), [2 * 1720 * 11, 2 * 1720 * 43]);
const range = { groupId: -1, from: PAST, to: TODAY };
const card = await groupLottery(range, ctx);
assert.deepEqual([card.final.wl, card.choices.map((c) => c.key)], [2 * 1720 * C, ['11', '200']]);
assert.equal((await groupLottery({ ...range, who: '11' }, ctx)).final.wl, 2 * 1720 * 11);
assert.equal((await groupLottery({ ...range, who: '12' }, ctx)).final.wl, 2 * 1720 * C); // not this group's: ignored

// One level failing: the others still show, and it says who is missing.
down.add('agent');
const part = await daily.dayReportScreen(g, who, '2026-12-14');
assert.ok(part.text.includes(`៛${riel(1720 * 11)}`) && part.text.includes('មិនរួមបញ្ចូល') && part.text.includes('agentB'));
assert.equal(await daily.savedReport('2026-12-14', who, { whole: true }), undefined);
down.clear();

// Buttons, tapped by an ordinary person in the group.
const tap = async (data) => {
  sent.length = 0;
  await onCallback({ id: '1', from: { id: 7, first_name: 'x' }, data, message: { message_id: 5, chat: { id: -1, type: 'supergroup', title: 'G' } } });
  const m = sent.at(-1);
  return { text: JSON.stringify(m), buttons: (m.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data) };
};
assert.deepEqual((await tap('DRTYPE')).buttons, ['DRTYPE_g', 'DRTYPE_11', 'DRTYPE_200', 'BACK']);
assert.deepEqual((await tap('DRTYPE_11')).buttons, ['DRNOW_11', 'TOTNOW_11', 'DRWHO']);
assert.ok((await tap('DRNOW_g')).buttons.includes(`DREP!_${TODAY}_g`));
const one = await tap('DRNOW_11');
assert.ok(one.text.includes('memA1') && !one.text.includes('agentB'));
const totals = await tap('TOTNOW_g');
assert.ok(totals.text.includes('agentB') && totals.text.includes(riel(1720 * C)));
assert.ok((await tap(`TOT_M_2026-12_g`)).buttons.includes('TOT_M_2026-11_g'));
// Anyone who isn't the group's (or everyone under the login) stays out of reach.
for (const key of ['DRNOW_12', 'DRNOW_a', 'TOTNOW_a', 'DRTYPE_100']) assert.ok(!/memA2|agentA|ទាំងអស់/.test((await tap(key)).text), key);
assert.ok(!/memA2|agentA/.test((await tap('WHOSYNC')).text));

// A group with one person goes straight to the report types, and can't look at others.
await dailySave({ groupId: -1, config: { enabled: true, loginId: 1, people: [agent('200', 'agentB')] } }, ctx);
assert.deepEqual((await tap('DRTYPE')).buttons, ['DRNOW_200', 'TOTNOW_200', 'BACK']);
assert.ok((await tap('DRNOW_11')).text.includes('agentB'));

// The scheduled run reports on each person followed.
const run = await runLogin(login, TODAY);
assert.deepEqual(run.reports.map((r) => [r.subject, r.ok]), [['', true], ['200', true]]);

// A login that is an agent itself: the agent and its members can be picked.
await db.insert(schema.lotteryLogins).values({ username: 'agentB', password: 'x', baseUrl: 'https://lotto.test/api', token: tokenFor({ userCode: '200', userRole: 'agent', username: 'agentB', nickname: 'សំណាង B' }) }).run();
await memberOptions(await getLogin(2, { secret: true }));
const [own] = (await loginsOverview()).filter((l) => l.id === 2);
assert.deepEqual(own.people.map((a) => [a.agent, a.agentCode, a.agentNick, a.members.map((m) => m.username)]), [['agentB', '200', 'សំណាង B', ['memB1', 'memB2']]]);
// A login above the agents still lists only those under it.
assert.deepEqual((await memberOptions(login)).map((a) => a.agent), ['agentA', 'agentB']);
const ownRun = await runLogin(await getLogin(2, { secret: true }), TODAY);
assert.deepEqual([ownRun.agents.error, ownRun.members.error, ownRun.totalsError], [null, null, null]);

// Many days at once: a run stays within its requests, and the next ones finish it.
const long = Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
const a1 = await getAgent(1);
let left = 30;
let runs = 0;
while (left && runs < 40) {
  calls.length = 0;
  const r = await collectDays(login, a1, long);
  assert.ok(calls.length <= 40 && r.missing < left && r.error === null, `${calls.length} calls, ${r.missing} missing`);
  left = r.missing;
  runs += 1;
}
assert.ok(left === 0 && runs >= 8, `${runs} runs`); // 11 calls a day, 3 days a run
// Two agents and two periods sharing one budget stay within it together.
await db.delete(schema.agentDailyTotals).run();
calls.length = 0;
const shared = callBudget();
const halves = await Promise.all([long.slice(0, 15), long.slice(15)].map((d) => subjectTotals(who, d, { budget: shared })));
assert.ok(calls.length <= 40 && halves.some((h) => h.missing) && shared.left >= 0, `${calls.length} calls`);

// People under different logins in one group: an agent from each, added up.
await dailySave({ groupId: -1, config: { enabled: true, people: [agent('100', 'agentA', 1), agent('200', 'agentB', 2)] } }, ctx);
cfg = await daily.dailyConfig(g.id);
assert.deepEqual(cfg.loginIds, [1, 2]);
who = await daily.groupSubject(cfg);
await db.delete(schema.drawReports).run();
const both = await daily.dayReportScreen(g, who, TODAY);
assert.ok(both.text.includes(`៛${riel(1720 * 66)}`) && both.text.includes(riel(1720 * 23)) && both.text.includes(riel(1720 * 43)));
assert.deepEqual((await db.select().from(schema.drawReports).all()).map((r) => [r.loginId, r.subject, r.ok]).sort(), [[1, '100', true], [2, '200', true]]);
const sums = await subjectTotals(who, ['2026-12-13', PAST]);
assert.deepEqual([sums.report.commissionKhr, sums.perDay.map((d) => d.report.commissionKhr), sums.people.map((p) => p.report.commissionKhr)], [2 * 2000 * 66, [2000 * 66, 2000 * 66], [2 * 2000 * 23, 2 * 2000 * 43]]);
assert.equal((await lotteryRange(who, [PAST, TODAY])).final, 2 * 1720 * 66);
assert.equal((await lotteryRange(who, [PAST, TODAY], { saved: true })).final, 2 * 1720 * 66);
assert.equal((await groupLottery({ ...range, who: '200' }, ctx)).final.wl, 2 * 1720 * 43); // the second login's, alone
assert.ok((await tap('TOTNOW_g')).text.includes(riel(1720 * 66)));
assert.ok((await tap('DREP!_2026-12-16_200')).text.includes(riel(1720 * 43)));
// 📤 / 📊: both logins' agents can be picked.
const dailyGet = (await im('tgcloud/endpoints/dailyGet.js')).default;
assert.deepEqual((await dailyGet({ groupId: -1 }, ctx)).agents.map((a) => a.username), ['agentA', 'agentB', 'agentB']);
// A manager with only one of the logins sees the group locked and can't change it.
await db.insert(schema.admins).values({ userId: 50, name: 'M', addedBy: 1 }).run();
await db.insert(schema.adminGroups).values({ userId: 50, groupId: g.id, role: 'manage' }).run();
await db.update(schema.lotteryLogins).set({ ownerId: 50 }).run();
const manager = { initData: { user: { id: 50, first_name: 'M' } } };
assert.equal((await dailyGet({ groupId: -1 }, manager)).locked, false);
const { eq } = await im(SDK['sdk/db']);
await db.update(schema.lotteryLogins).set({ ownerId: 0 }).where(eq(schema.lotteryLogins.id, 2)).run();
assert.equal((await dailyGet({ groupId: -1 }, manager)).locked, true);
await assert.rejects(dailySave({ groupId: -1, config: { enabled: true, people: [agent('100', 'agentA', 1)] } }, manager), /another admin/);
// 🖼 / 📊 to the admin, or into the group when asked; days still to fetch come in parts.
const agentSend = (await im('tgcloud/endpoints/agentSend.js')).default;
const file = async (more, as = ctx) => {
  for (let done = -1; ;) {
    const r = await agentSend({ groupId: -1, agentId: 1, kind: 'image', day: PAST, ...more }, as);
    if (!(r.progress?.done > done)) return r;
    done = r.progress.done;
  }
};
const albums = () => sent.filter((b) => b.media).map((b) => Number(b.chat_id));
sent.length = 0;
assert.deepEqual(await file({}), { sent: true, problems: [], progress: null });
assert.deepEqual(albums(), [ADMIN_IDS[0]]);
assert.equal((await file({ to: 'group' })).sent, true);
assert.deepEqual(albums(), [ADMIN_IDS[0], -1]);
const logged = (await db.select().from(schema.activity).all()).filter((r) => r.action === 'group.agentfile');
assert.equal(logged.length, 1); // only the group's
await assert.rejects(file({ to: 'group' }, { initData: { user: { id: 77, first_name: 'X' } } }));
down.add('chat');
await assert.rejects(file({ to: 'group' }), /ចូលក្រុម/);
down.delete('chat');
await db.update(schema.groups).set({ lifetime: false }).run();
await db.delete(schema.subscriptions).run(); // its free trial
await assert.rejects(file({ to: 'group' }), /ផុតកំណត់/);
await db.update(schema.groups).set({ lifetime: true, status: 'left' }).run();
await assert.rejects(file({ to: 'group' }), /មិននៅក្នុងក្រុម/);
await db.update(schema.groups).set({ status: 'active' }).run();
assert.equal(albums().length, 3); // the refused ones never got there, bar the kicked one

// 📤 The auto-send's Excel has today so far; the one asked for stops at yesterday.
const lastDay = (r) => [r.missing, [...r.days.keys()].sort().at(-1)];
assert.deepEqual(lastDay(await collectMonth(login, a1, '2026-12')), [0, PAST]);
assert.deepEqual(lastDay(await collectMonth(login, a1, '2026-12', { withToday: true })), [0, TODAY]);
// Today out of reach (no requests left): the month goes without it.
await db.delete(schema.agentDailyTotals).where(eq(schema.agentDailyTotals.day, TODAY)).run();
assert.deepEqual(lastDay(await collectMonth(login, a1, '2026-12', { withToday: true, budget: { left: 0 } })), [0, PAST]);
// 'must': today is asked for again rather than left out, or sent as it was earlier.
down.add('agent');
assert.equal((await collectMonth(login, a1, '2026-12', { withToday: 'must' })).missing, 1);
down.delete('agent');
assert.deepEqual(lastDay(await collectMonth(login, a1, '2026-12', { withToday: 'must' })), [0, TODAY]);
skipped += 400_000; // the saved copy of today is old now
down.add('agent');
assert.equal((await collectMonth(login, a1, '2026-12', { withToday: 'must' })).missing, 1);
assert.deepEqual(lastDay(await collectMonth(login, a1, '2026-12', { withToday: true })), [0, TODAY]);
down.delete('agent');
// One at a time, each once: two logins' runs, then two groups' files.
await db.update(schema.lotteryLogins).set({ enabled: true, times: '19:00', ranDay: '', ranSlot: '' }).run();
const runs1 = [];
for (let i = 0; i < 3; i++) runs1.push((await runDue({ limit: 1 })).map((r) => r.login.id));
assert.deepEqual(runs1, [[1], [2], []]);
const { runAutoSends } = await im('tgcloud/lib/autosend.js');
await upsertGroup(-2, 'H');
const h = await getGroup(-2);
await dailySave({ groupId: -2, config: { enabled: true, people: [agent('100', 'agentA', 1)] } }, ctx);
for (const id of [g.id, h.id]) await db.insert(schema.groupAutoSend).values({ groupId: id, enabled: true, time: '19:30', agentIds: '[1]', sendImage: true, sendExcel: false, setBy: 1 }).run();
sent.length = 0;
for (const n of [1, 1, 0]) assert.equal(await runAutoSends({ limit: 1 }), n);
assert.deepEqual(albums(), [-1, -2]);

// Four agents in one group while the server is busy (503): one agent a minute,
// each sent once, the refused ones again later, and nothing else held up.
const { requestGate, openSession } = await im('tgcloud/lib/logins.js');
await db.delete(schema.groupAutoSend).run();
await db.delete(schema.settings).run();
await dailySave({ groupId: -1, config: { enabled: true, people: [agent('100', 'agentA', 1), agent('200', 'agentB', 2)] } }, ctx);
for (const code of ['300', '400']) await db.insert(schema.agents).values({ loginId: 1, userCode: code, username: `agent${code}`, members: '[{"userCode":"11","username":"memA1","nickname":""}]' }).run();
const four = (await db.select().from(schema.agents).all()).filter((a) => !(a.loginId === 2 && a.userCode === '100')).map((a) => a.id);
const picked = [1, ...four.filter((id) => id !== 1)].slice(0, 4);
assert.equal(picked.length, 4);
for (const id of picked) { // the finished days are in already, as on any evening
  const a = await getAgent(id);
  for (let r = { missing: 1 }; r.missing;) r = await collectDays(await getLogin(a.loginId, { secret: true }), a, Array.from({ length: 16 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`));
}
const auto = (over = {}) => db.insert(schema.groupAutoSend).values({ groupId: g.id, enabled: true, time: '19:30', agentIds: JSON.stringify(picked), sendImage: true, sendExcel: false, setBy: 1, ...over }).run();
const minute = (n = 1) => { skipped += n * 60_000; };
const tick = () => runAutoSends({ limit: 1 });
const sentDay = async (id) => (await db.select().from(schema.groupAutoSend).all()).find((r) => r.groupId === id).sentDay;
await auto();
sent.length = 0;
assert.equal(await tick(), 1);
assert.equal(albums().length, 1); // one agent a minute
minute();
down.add('agent'); // busy for the second agent and the third
await tick(); minute(); await tick();
assert.equal(albums().length, 1);
assert.equal(await sentDay(g.id), ''); // not given up
await auto({ groupId: h.id, agentIds: '[1]' });
down.delete('agent');
for (let i = 0; i < 12 && !((await sentDay(g.id)) && (await sentDay(h.id))); i++) { minute(); await tick(); }
assert.deepEqual([await sentDay(g.id), await sentDay(h.id)], [TODAY, TODAY]);
assert.deepEqual(albums().sort(), [-1, -1, -1, -1, -2]); // every agent once, and the other group's
assert.equal(sent.filter((b) => b.chat_id === 1).length, 0); // nothing went wrong in the end
assert.equal(await tick(), 0);

// Busy all evening: the last try still goes, with the copy of today there is.
await db.update(schema.groupAutoSend).set({ enabled: false }).run();
await db.delete(schema.settings).run();
await db.update(schema.groupAutoSend).set({ enabled: true, sentDay: '', agentIds: '[1]' }).where(eq(schema.groupAutoSend.groupId, g.id)).run();
sent.length = 0;
down.add('agent');
let tries = 0;
for (let i = 0; i < 60 && !(await sentDay(g.id)); i++) { minute(); tries += await tick(); }
assert.deepEqual([await sentDay(g.id), albums().length], [TODAY, 1]);
assert.ok(tries >= 5 && tries <= 6, `${tries} tries`);
down.delete('agent');

// Begun before midnight, finished after it, for the day it was meant for.
await db.delete(schema.settings).run();
await db.update(schema.groupAutoSend).set({ sentDay: '', agentIds: JSON.stringify(picked.slice(0, 2)) }).where(eq(schema.groupAutoSend.groupId, g.id)).run();
skipped += Date.parse('2026-12-16T23:59:10+07:00') - Date.now();
sent.length = 0;
assert.equal(await tick(), 1);
minute();
for (let i = 0; i < 5 && !(await sentDay(g.id)); i++) { await tick(); minute(); }
assert.deepEqual([await sentDay(g.id), albums().length], [TODAY, 2]);

// A run cut off before its file went out is tried again; one cut off while
// posting isn't sent twice, but said.
const cutOff = async (out) => {
  await db.update(schema.groupAutoSend).set({ sentDay: '', time: '00:01', agentIds: '[1]' }).where(eq(schema.groupAutoSend.groupId, g.id)).run();
  await db.delete(schema.settings).run();
  await db.insert(schema.settings).values({ key: `autosend:${g.id}`, value: JSON.stringify({ day: '2026-12-17', agents: { 1: { sent: [], tries: 0, at: 0, got: null, started: Math.floor(Date.now() / 1000), out, over: false, problems: [] } } }) }).run();
  sent.length = 0;
};
await cutOff(null);
assert.equal(await tick(), 0); // may still be running
minute(4);
for (let i = 0; i < 25 && !((await sentDay(g.id)) === '2026-12-17'); i++) { await tick(); minute(); }
assert.deepEqual([albums().length, sent.filter((b) => b.chat_id === 1).length], [1, 0]);
await cutOff('image');
assert.equal(await tick(), 0); // may still be running
minute(4);
await tick();
assert.deepEqual([albums().length, sent.filter((b) => b.chat_id === 1).length, await sentDay(g.id)], [0, 1, '2026-12-17']);

// The gate: two at a time, spaced; a busy server is asked again, but not for ever.
let running = 0;
let most = 0;
const gate = requestGate();
await Promise.all(Array.from({ length: 6 }, () => gate(async () => { most = Math.max(most, ++running); await new Promise((r) => realTimeout(r, 15)); running--; })));
assert.equal(most, 2);
down.add('agent');
const before = calls.length;
const session = openSession(login);
const ask = () => session('https://lotto.test/api/report/daily-report/all?filterByLevel=agent&filterByDate=2026-12-16');
assert.deepEqual((await Promise.all(Array.from({ length: 6 }, ask))).map((r) => r.status), Array(6).fill(503));
assert.equal(calls.length - before, 12); // 6, and 6 repeats at most
down.delete('agent');

// A login deleted: only its people go; the last one switches the group off.
await daily.dropLoginFromGroups(1);
cfg = await daily.dailyConfig(g.id);
assert.deepEqual([cfg.enabled, cfg.loginId, cfg.people.map((p) => p.code)], [true, 2, ['200']]);
await daily.dropLoginFromGroups(2);
cfg = await daily.dailyConfig(g.id);
assert.deepEqual([cfg.enabled, cfg.loginId, cfg.people], [false, 0, []]);
console.log('PEOPLE OK');

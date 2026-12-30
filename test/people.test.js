// A group that follows several lottery members and agents: its settings, the
// by-draw report and totals added up, one person at a time, and who may be
// looked at. In-memory database, fake Telegram and lottery API.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { AGENTS, calls, down, lottery, tokenFor } from './fakelottery.js';

const root = new URL('../', import.meta.url);
const SDK = { sdk: 'dev/sdk/index.js', 'sdk/db': 'dev/sdk/db.js' };
registerHooks({ resolve: (s, c, n) => (SDK[s] ? { url: new URL(SDK[s], root).href, shortCircuit: true } : n(s, c)) });
process.env.BOT_TOKEN = 'test';
const im = (p) => import(new URL(p, root).href);

const NOW = Date.parse('2026-12-16T20:00:00+07:00');
const started = performance.now();
Date.now = () => NOW + Math.floor(performance.now() - started);
const TODAY = '2026-12-16';
const PAST = '2026-12-15';

const sent = [];
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://lotto.test/')) return lottery(url, init);
  const method = String(url).split('/').at(-1);
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  if (/^(send|editMessageText)/.test(method)) sent.push(body);
  return Response.json({ ok: true, result: method === 'getMe' ? { id: 99, username: 'b' } : { message_id: 1 } });
};

const { open } = await im(SDK['sdk/db']);
const schema = await im('tgcloud/schema.js');
open(':memory:', schema);
const { db } = await im(SDK.sdk);
const daily = await im('tgcloud/lib/daily.js');
const { loginsOverview, memberOptions, subjectTotals } = await im('tgcloud/lib/agents.js');
const { lotteryRange } = await im('tgcloud/lib/lotterysum.js');
const { getLogin } = await im('tgcloud/lib/logins.js');
const { runLogin } = await im('tgcloud/lib/schedule.js');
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

const member = (code, agentCode, name = '') => ({ kind: 'member', code, name, agentCode });
const agent = (code, name = '') => ({ kind: 'agent', code, name, agentCode: code });
const check = (people, more) => daily.checkDaily({ enabled: true, loginId: 1, people, ...more });

// Settings: checked, no one twice, a picked agent takes in its members.
assert.equal(check([]).error, 'member');
assert.equal(check([member('x', '100')]).error, 'member');
assert.equal(check([member('11', '100')], { loginId: 0 }).error, 'member');
assert.equal(check(Array.from({ length: 31 }, (_, i) => member(String(i), '9'))).error, 'people');
assert.deepEqual(check([member('11', '100'), agent('100'), member('21', '200'), member('21', '200')]).values.people.map((p) => p.code), ['100', '21']);
assert.deepEqual(daily.checkDaily({ enabled: false, loginId: 1, people: [] }).values, { enabled: false, loginId: 0, people: [] });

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
const t = await subjectTotals(login, who, [PAST]);
assert.deepEqual([t.report.commissionKhr, t.report.winLoseAmountKhr, t.send.winLoseAmountKhr], [2000 * C, 1800 * C, 80 * C]);
assert.deepEqual(t.people.map((p) => p.report.commissionKhr), [2000 * 11, 2000 * 43]);
// Someone whose agent is gone: an error with the name, not a short total.
await assert.rejects(subjectTotals(login, { ...who, people: [...who.people, { kind: 'member', key: '9', code: '9', name: 'lost', agentCode: '900' }] }, [PAST]), /lost/);

// The by-draw report: fetched in one call per level (and 📤), then read back.
calls.length = 0;
const screen = await daily.dayReportScreen(g, cfg, who, TODAY, { canSwitch: true });
assert.equal(calls.filter((c) => c.startsWith('report/daily-report')).length, 4);
const riel = (n) => n.toLocaleString('en-US');
for (const text of [`៛${riel(1720 * C)}`, `ចាក់ ៛${riel(2000 * C)}`, 'memA1', 'agentB', riel(1720 * 11), riel(1720 * 43), '👤 40%']) assert.ok(screen.text.includes(text), text);
assert.equal((screen.text.match(/4:30/g) ?? []).length, 2); // draws merged: one row each for the report and 📤
calls.length = 0;
await daily.dayReportScreen(g, cfg, who, TODAY);
assert.equal(calls.length, 0);
assert.deepEqual([...await daily.reportDays(1, PAST, TODAY, who)], [TODAY]);

// Today in the Mini App card: live by-draw numbers, the parts adding up to the total.
const live = await lotteryRange(login, who, [PAST, TODAY]);
assert.equal(live.final, 2 * 1720 * C);
assert.deepEqual(live.people.map((p) => p.final), [2 * 1720 * 11, 2 * 1720 * 43]);
const range = { groupId: -1, from: PAST, to: TODAY };
const card = await groupLottery(range, ctx);
assert.deepEqual([card.final.wl, card.choices.map((c) => c.key)], [2 * 1720 * C, ['11', '200']]);
assert.equal((await groupLottery({ ...range, who: '11' }, ctx)).final.wl, 2 * 1720 * 11);
assert.equal((await groupLottery({ ...range, who: '12' }, ctx)).final.wl, 2 * 1720 * C); // not this group's: ignored

// One level failing: the others still show, and it says who is missing.
down.add('agent');
const part = await daily.dayReportScreen(g, cfg, who, '2026-12-14');
assert.ok(part.text.includes(`៛${riel(1720 * 11)}`) && part.text.includes('មិនរួមបញ្ចូល') && part.text.includes('agentB'));
assert.equal(await daily.savedReport(1, '2026-12-14', who, { whole: true }), undefined);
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
await db.insert(schema.lotteryLogins).values({ username: 'agentB', password: 'x', baseUrl: 'https://lotto.test/api', token: tokenFor({ userCode: '200', userRole: 'agent', username: 'agentB', nickname: 'B' }) }).run();
await memberOptions(await getLogin(2, { secret: true }));
const [own] = (await loginsOverview()).filter((l) => l.id === 2);
assert.deepEqual(own.people.map((a) => [a.agent, a.agentCode, a.agentNick, a.members.map((m) => m.username)]), [['agentB', '200', 'B', ['memB1', 'memB2']]]);
// A login above the agents still lists only those under it.
assert.deepEqual((await memberOptions(login)).map((a) => a.agent), ['agentA', 'agentB']);
const ownRun = await runLogin(await getLogin(2, { secret: true }), TODAY);
assert.deepEqual([ownRun.agents.error, ownRun.members.error, ownRun.totalsError], [null, null, null]);
console.log('PEOPLE OK');

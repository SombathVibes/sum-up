// The daily bank report (lib/bankauto.js) and its /sync switch, on an
// in-memory database with a fake clock, Telegram and sync helper.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const root = new URL('../', import.meta.url);
const SDK = { sdk: 'dev/sdk/index.js', 'sdk/db': 'dev/sdk/db.js' };
registerHooks({ resolve: (s, c, n) => (SDK[s] ? { url: new URL(SDK[s], root).href, shortCircuit: true } : n(s, c)) });
process.env.BOT_TOKEN = 'test';

let clock;
Date.now = () => clock;
const at = (day, hhmm) => { clock = Date.parse(`${day}T${hhmm}:00+07:00`); };

const sent = [];
const left = [];
let helperUp = true;
let refuse = null; // chat id whose messages fail
globalThis.fetch = async (url, init) => {
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  if (String(url).endsWith('/history')) return helperUp ? Response.json({ messages: [], maxId: 5 }) : new Response('down', { status: 502 });
  const method = String(url).split('/').at(-1);
  if (method === 'leaveChat') {
    left.push(body.chat_id);
    if (body.chat_id === -5) return Response.json({ ok: false, error_code: 403, description: 'Forbidden: bot is not a member of the supergroup chat' }, { status: 403 });
    if (body.chat_id === -6) return Response.json({ ok: false, error_code: 429, description: 'Too Many Requests' }, { status: 429 });
  }
  if (/^(send|editMessageText)/.test(method)) {
    if (body.chat_id === refuse) return Response.json({ ok: false, error_code: 403, description: 'Forbidden: bot was kicked' }, { status: 403 });
    sent.push({ method, ...body });
  }
  return Response.json({ ok: true, result: method === 'getMe' ? { id: 99, username: 'b' } : { message_id: 1 } });
};

const { open } = await import(new URL(SDK['sdk/db'], root).href);
const schema = await import(new URL('tgcloud/schema.js', root).href);
open(':memory:', schema);
const { db } = await import(new URL(SDK.sdk, root).href);
const { runBankAuto, setBankAuto } = await import(new URL('tgcloud/lib/bankauto.js', root).href);
const { getGroup, saveMessages, upsertGroup } = await import(new URL('tgcloud/lib/store.js', root).href);
const { ADMIN_IDS, WHITELIST_BOTS } = await import(new URL('tgcloud/lib/config.js', root).href);
const onCallback = (await import(new URL('tgcloud/handlers/callback_query.js', root).href)).default;
const BOSS = ADMIN_IDS[0];
const BANK = Number(Object.keys(WHITELIST_BOTS)[0]);

at('2026-12-16', '10:00');
for (const id of [-1, -2, -3]) await upsertGroup(id, `G${id}`);
const g1 = await getGroup(-1);
await saveMessages(g1.id, [{ tgMessageId: 1, botTgId: BANK, amount: 400000, currency: 'KHR', date: clock / 1000, text: 'x' }]);

// Off by default.
at('2026-12-16', '21:00');
assert.equal(await runBankAuto(), 0);
assert.equal(sent.length, 0);

// Switched on before 21:00: not before the time, once at it, again the next day.
at('2026-12-16', '20:00');
assert.equal(await setBankAuto(g1.id, 77, '21:00'), true);
at('2026-12-16', '20:59');
assert.equal(await runBankAuto(), 0);
at('2026-12-16', '21:00');
assert.equal(await runBankAuto(), 1);
assert.deepEqual([sent.length, sent[0].chat_id], [1, -1]); // only the group switched on
assert.ok(sent[0].rich_message.html.includes('16/12/2026') && sent[0].rich_message.html.includes('4,000') && sent[0].rich_message.html.includes('ស្វ័យប្រវត្តិ'));
at('2026-12-16', '21:01');
assert.equal(await runBankAuto(), 0);
at('2026-12-17', '00:00');
assert.equal(await runBankAuto(), 0);
at('2026-12-17', '21:00');
assert.equal(await runBankAuto(), 1);

// Switched on after 21:00: from tomorrow.
const g2 = await getGroup(-2);
at('2026-12-17', '22:00');
assert.equal(await setBankAuto(g2.id, 77, '21:00'), false);
assert.equal(await runBankAuto(), 0);

// The helper down: the report still goes, with a private warning. A refused group doesn't stop the other.
sent.length = 0;
helperUp = false;
refuse = -1;
at('2026-12-18', '21:00');
assert.equal(await runBankAuto(), 1);
assert.deepEqual(sent.filter((m) => m.chat_id === -2).length, 1);
assert.equal(sent.filter((m) => m.chat_id === 77).length, 3); // 2 sync warnings, 1 not sent
helperUp = true;
refuse = null;

// Expired: nothing is posted.
at('2027-03-01', '21:00');
assert.equal(await runBankAuto(), 0);

// The /sync button: super admins only; on, then off.
at('2026-12-19', '10:00');
const tap = (id) => onCallback({ id: '1', from: { id, first_name: 'A' }, data: 'BANKAUTO', message: { message_id: 9, chat: { id: -3, type: 'group', title: 'G-3' } } });
await tap(123456);
assert.equal((await getGroup(-3)).bankAutoBy, 0);
sent.length = 0;
await tap(BOSS);
assert.equal((await getGroup(-3)).bankAutoBy, BOSS);
assert.ok(sent.at(-1).text.includes('starting today') && JSON.stringify(sent.at(-1).reply_markup).includes('21:00: ON'));
await tap(BOSS);
assert.equal((await getGroup(-3)).bankAutoBy, 0);
assert.ok(JSON.stringify(sent.at(-1).reply_markup).includes('21:00: OFF'));
// The Mini App's switch, sync and agent files: who may use them.
const ep = async (name) => (await import(new URL(`tgcloud/endpoints/${name}.js`, root).href)).default;
const as = (id) => ({ initData: { user: { id, first_name: 'A' } } });
const [bankAuto, groupSync, agentSend] = await Promise.all(['bankAuto', 'groupSync', 'agentSend'].map(ep));
assert.deepEqual(await bankAuto({ groupId: -3, on: true }, as(BOSS)), { groupId: -3, bankAuto: true, bankAutoTime: '21:00', startsToday: true });
assert.equal((await getGroup(-3)).bankAutoBy, BOSS);
await assert.rejects(bankAuto({ groupId: -3, on: false }, as(123456)), /super admins/);
await assert.rejects(groupSync({ groupId: -3, what: 'today' }, as(123456)));
await assert.rejects(agentSend({ groupId: -3, agentId: 1, kind: 'excel', month: '2026-12' }, as(123456)));
assert.equal((await groupSync({ groupId: -3, what: 'month', month: '2026-12' }, as(BOSS))).count, 0);
await assert.rejects(groupSync({ groupId: -3, what: 'month', month: '2027-01' }, as(BOSS)), /Pick what/);
// A viewer of the group may look, not sync or send files.
await db.insert(schema.admins).values({ userId: 555, name: 'V', addedBy: 0 }).run();
await db.insert(schema.adminGroups).values({ userId: 555, groupId: (await getGroup(-3)).id, role: 'view' }).run();
await assert.rejects(groupSync({ groupId: -3, what: 'today' }, as(555)));
await assert.rejects(agentSend({ groupId: -3, agentId: 1, kind: 'excel', month: '2026-12' }, as(555)));
// Another time: kept by the switch, sent at that time only, and the next one is
// the next time the clock shows it (also when today's already went).
const g3 = async () => getGroup(-3);
const posts = () => sent.filter((m) => m.chat_id === -3).length;
await assert.rejects(bankAuto({ groupId: -3, on: true, time: '25:00' }, as(BOSS)));
assert.equal((await bankAuto({ groupId: -3, on: true, time: '18:30' }, as(BOSS))).startsToday, true);
at('2026-12-19', '18:29');
sent.length = 0;
await runBankAuto();
assert.equal(posts(), 0);
at('2026-12-19', '18:30');
await runBankAuto();
await runBankAuto();
assert.equal(posts(), 1);
at('2026-12-19', '19:00');
assert.equal((await bankAuto({ groupId: -3, on: true, time: '08:00' }, as(BOSS))).startsToday, false); // passed: tomorrow
await runBankAuto();
assert.equal(posts(), 1);
assert.equal((await bankAuto({ groupId: -3, on: true, time: '20:00' }, as(BOSS))).startsToday, true); // later today: again today
at('2026-12-19', '20:00');
await runBankAuto();
assert.equal(posts(), 2);
await bankAuto({ groupId: -3, on: false }, as(BOSS));
assert.deepEqual([(await g3()).bankAutoBy, (await g3()).bankAutoTime], [0, '20:00']);
// The private panel: a short menu, with the groups a tap away, paged.
for (let i = 4; i <= 13; i++) await upsertGroup(-i, `G-${String(i).padStart(2, '0')}`);
const press = async (id, data) => {
  sent.length = 0;
  await onCallback({ id: '1', from: { id, first_name: 'A' }, data, message: { message_id: 9, chat: { id, type: 'private' } } });
  return sent.at(-1)?.reply_markup.inline_keyboard.map((r) => r.map((b) => b.callback_data ?? null)) ?? null;
};
const home = await press(BOSS, 'ADMIN_HOME');
assert.ok(home.some((r) => r[0] === 'ADMIN_P_0') && !home.flat().some((d) => d?.startsWith('GROUP_')));
const list = await press(BOSS, 'ADMIN_P_0');
assert.equal(list.filter((r) => r[0]?.startsWith('GROUP_')).length, 10);
assert.deepEqual([list.at(-2)[2], list.at(-1)], ['ADMIN_P_1', ['ADMIN_HOME', 'ADMIN_P_0']]);
assert.equal((await press(BOSS, 'ADMIN_P_1')).filter((r) => r[0]?.startsWith('GROUP_')).length, 3);
assert.ok((await press(BOSS, 'GROUP_-4')).flat().includes('@-4:ADMIN_P_0')); // back to the list
assert.deepEqual(await press(BOSS, '@-4:ADMIN_P_0'), list);
assert.deepEqual((await press(555, 'ADMIN_HOME'))[0], ['GROUP_-3']); // one group: right on the menu
assert.equal(await press(123456, 'ADMIN_P_0'), null); // not an admin
// 🚪 Leaving a group: super admins only, asked first; hidden, silent, and back when the bot is added again.
const onMessage = (await import(new URL('tgcloud/handlers/message.js', root).href)).default;
const status = async (id) => (await getGroup(id)).status;
assert.ok((await press(BOSS, 'GROUP_-4')).flat().includes('@-4:LEAVE'));
assert.ok(!(await press(555, 'GROUP_-3')).flat().includes('@-3:LEAVE')); // a viewer
await press(555, '@-3:LEAVEYES');
assert.deepEqual([left, await status(-3)], [[], 'active']);
assert.deepEqual(await press(BOSS, '@-4:LEAVE'), [['@-4:LEAVEYES'], ['@-4:BACK']]);
assert.equal(left.length, 0);
await setBankAuto((await getGroup(-4)).id, BOSS, '21:30');
assert.ok(!(await press(BOSS, '@-4:LEAVEYES')).flat().includes('GROUP_-4'));
assert.deepEqual([left, await status(-4)], [[-4], 'left']);
assert.ok(!(await press(BOSS, 'GROUP_-4')).flat().includes('@-4:LEAVE')); // an old button: the list
at('2026-12-19', '21:30');
sent.length = 0;
await runBankAuto();
assert.equal(sent.filter((m) => m.chat_id === -4).length, 0);
await press(BOSS, '@-5:LEAVEYES'); // already removed from it: hidden all the same
await press(BOSS, '@-6:LEAVEYES'); // Telegram failed: nothing changes
assert.deepEqual([await status(-5), await status(-6)], ['left', 'active']);
const inChat = (extra) => onMessage({ message_id: 1, date: clock / 1000, chat: { id: -4, type: 'group', title: 'G' }, from: { id: 1 }, ...extra });
await inChat({ new_chat_members: [{ id: 98, is_bot: true }] }); // another bot
await inChat({ text: 'hello' });
assert.equal(await status(-4), 'left');
await inChat({ new_chat_members: [{ id: 99, is_bot: true }] });
assert.equal(await status(-4), 'active');
const groupLeave = await ep('groupLeave');
await assert.rejects(groupLeave({ groupId: -4 }, as(555)), /super admins/);
await groupLeave({ groupId: -4 }, as(BOSS));
assert.equal(await status(-4), 'left');
await inChat({ text: '/menu' });
assert.equal(await status(-4), 'active');
console.log('BANK AUTO OK');

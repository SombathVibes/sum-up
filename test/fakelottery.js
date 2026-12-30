// A pretend lottery API: two agents with two members each. Every member of
// code c has, per draw (two a day): bet 1000c, payout 100c, win/lose 900c;
// 📤 សាង bet 100c with 40c as the user's share. So a member's day is bet
// 2000c, payout 200c and a final result of 1800c − 80c = 1720c.
export const AGENTS = [
  { code: '100', name: 'agentA', members: [['11', 'memA1'], ['12', 'memA2']] },
  { code: '200', name: 'agentB', members: [['21', 'memB1'], ['22', 'memB2']] },
];
export const calls = []; // paths asked for
export const down = new Set(); // levels ('member' / 'agent') that fail

/** A token saying who signed in, as the real API's (a JWT). */
export const tokenFor = (user) => `h.${Buffer.from(JSON.stringify(user)).toString('base64url')}.s`;

export function lottery(input, init) {
  const url = new URL(input);
  const q = url.searchParams;
  const path = url.pathname.replace(/^\/api\//, '');
  calls.push(`${path} ${q.get('filterByLevel')}`);
  if (path === 'auth/login') return Response.json({ token: 't' });
  const members = AGENTS.flatMap((a) => a.members.map(([code, name]) => ({ code, name, agent: a })));
  if (path === 'user/list-user-levels') {
    // An agent's own login: no agents under it, and only its members.
    let me = {};
    try { me = JSON.parse(Buffer.from(init.headers.Authorization.split('.')[1], 'base64url')); } catch { /* a login above the agents */ }
    if (me.userRole === 'agent') {
      return Response.json({ data: q.get('filterByLevel') === 'agent' ? [] : members.filter((m) => m.agent.code === me.userCode).map((m) => ({ username: m.name, userCode: m.code, agentCode: m.agent.code })) });
    }
    const list = q.get('filterByLevel') === 'agent' ? AGENTS.map((a) => ({ username: a.name, userCode: a.code }))
      : members.map((m) => ({ username: m.name, userCode: m.code, agentCode: m.agent.code }));
    return Response.json({ data: list });
  }
  const only = q.get('filterByUserCode');
  if (path.endsWith('total-report/all')) {
    const send = path.startsWith('send/');
    const mine = members.filter((m) => !only || m.agent.code === only || m.code === only);
    return Response.json({ data: { settlements: mine.map(({ code, name }) => {
      const c = Number(code);
      return { username: name, userCode: code, commissionKhr: send ? 200 * c : 2000 * c, rewardAmountKhr: send ? 0 : 200 * c, winLoseAmountKhr: send ? 80 * c : 1800 * c, betAmount2DKhr: 1 };
    }) } });
  }
  if (path === 'report/daily-report/all') {
    const level = q.get('filterByLevel');
    if (down.has(level)) return new Response('{"message":"busy"}', { status: 503 });
    const send = q.get('isSend') === 'true';
    const users = (level === 'agent' ? AGENTS.map((a) => ({ code: a.code, name: a.name, sum: a.members.reduce((n, [c]) => n + Number(c), 0) }))
      : members.map((m) => ({ ...m, sum: Number(m.code) }))).filter((u) => !only || u.code === only);
    const day = q.get('filterByDate');
    // November's days sell in every lottery: the most calls a day can take.
    const lotteries = day.startsWith('2026-11') ? ['LEAP', 'VN1', 'VN2', 'TN', 'KH', 'SC', 'TH', 'KP'] : ['LEAP'];
    const rows = users.flatMap((u) => ['10:30', '16:30'].map((t) => ({
      username: u.name, drawAtPP: `${day} ${t}:00`, drawCode: t, betAmountKhr: (send ? 100 : 1000) * u.sum, commissionKhr: (send ? 100 : 1000) * u.sum,
      rewardAmountKhr: send ? 0 : 100 * u.sum, winLoseAmountKhr: (send ? 100 : 900) * u.sum, winLoseAmountKhrUser: 40 * u.sum, winLoseAmountKhrCompany: 60 * u.sum,
      userSendShare: '40%', companySendShare: '60%',
    })));
    const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
    const summary = { betAmount2DKhr: sum('betAmountKhr'), ...Object.fromEntries(['commissionKhr', 'rewardAmountKhr', 'winLoseAmountKhr', 'winLoseAmountKhrUser', 'winLoseAmountKhrCompany'].map((k) => [k, sum(k)])), userSendShare: '40%', companySendShare: '60%' };
    return Response.json({ data: { items: lotteries.map((lotteryType) => ({ lotteryType, upperLineSale: { lotteryType, date: day, summary, items: rows } })), upperSummary: {}, underSummary: { totalAmounts: [] } } });
  }
  return Response.json({ data: {} });
}

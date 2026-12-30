// 📊 / 🖼 Sends one agent's month Excel or day images to the caller's private
// chat with the bot (the group's managers), like the private panel's 📊 Excel
// ភ្នាក់ងារ. { sent, problems, progress }: a month with many days to fetch takes
// several calls (each saves what it got); progress { done, total } says to ask again.

import { EndpointError } from 'sdk';
import { getAgent, imageDays } from '../lib/agents.js';
import { sendAgent } from '../lib/autosend.js';
import { dailyConfig } from '../lib/daily.js';
import { parseDayKey } from '../lib/dates.js';
import { requireGroup } from '../lib/endpoint.js';
import { getLogin } from '../lib/logins.js';

export default async function (input, ctx) {
  const { user, group } = await requireGroup(ctx, input.groupId, 'manage');
  const cfg = await dailyConfig(group.id);
  if (!cfg.loginId) throw new EndpointError('ក្រុមនេះមិនទាន់មាន Login ឆ្នោតទេ។', { code: 'NO_LOGIN' });
  const agent = await getAgent(Number(input.agentId));
  const login = cfg.loginIds.includes(agent?.loginId) ? await getLogin(agent.loginId, { secret: true }) : null;
  if (!login) throw new EndpointError('Unknown agent.', { code: 'BAD_AGENT' });

  // Both cover the same days as the bot's own buttons: this month and the two before.
  const span = imageDays();
  const excel = input.kind === 'excel';
  const day = excel ? `${input.month}-01` : String(input.day ?? '');
  if (!parseDayKey(day) || day < span.first || day > span.today) throw new EndpointError('Pick a date.', { code: 'BAD_RANGE' });

  let progress = null;
  const problems = await sendAgent(login, agent, user.id, day, { sendImage: !excel, sendExcel: excel, groupId: group.id, onProgress: (p) => { progress = p; } });
  if (problems.some((p) => /forbidden|chat not found/i.test(p))) {
    throw new EndpointError('សូមបើក chat ជាមួយ bot ហើយចុច Start ជាមុន ទើប bot អាចផ្ញើទៅអ្នកបាន។', { code: 'NO_CHAT' });
  }
  // ☁️ alone: the file came, only its Google Drive copy failed.
  return { sent: problems.every((p) => p.startsWith('☁️')), problems, progress };
}

// 📊 / 🖼 Sends one agent's month Excel or day images to the caller's private
// chat with the bot (the group's managers), like the private panel's 📊 Excel
// ភ្នាក់ងារ. { sent, problems, progress }: a month with many days to fetch takes
// several calls (each saves what it got); progress { done, total } says to ask again.

import { EndpointError } from 'sdk';
import { logActivity } from '../lib/activity.js';
import { getAgent, imageDays } from '../lib/agents.js';
import { sendAgent } from '../lib/autosend.js';
import { dailyConfig } from '../lib/daily.js';
import { parseDayKey } from '../lib/dates.js';
import { requireGroup } from '../lib/endpoint.js';
import { getLogin } from '../lib/logins.js';
import { hasActiveSubscription } from '../lib/store.js';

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

  // Into the group only when asked for: everyone there sees it.
  const toGroup = input.to === 'group';
  if (toGroup && group.status !== 'active') throw new EndpointError('Bot មិននៅក្នុងក្រុមនេះទេ។', { code: 'NO_CHAT' });
  if (toGroup && !(await hasActiveSubscription(group))) throw new EndpointError('ការជាវរបស់ក្រុមនេះផុតកំណត់ — មិនអាចផ្ញើទៅក្រុមបានទេ។', { code: 'EXPIRED' });

  let progress = null;
  const problems = await sendAgent(login, agent, toGroup ? group.tgId : user.id, day, { sendImage: !excel, sendExcel: excel, groupId: group.id, onProgress: (p) => { progress = p; } });
  if (problems.some((p) => /forbidden|chat not found/i.test(p))) {
    if (toGroup) throw new EndpointError('Bot មិនអាចផ្ញើចូលក្រុមនេះបានទេ — សូមពិនិត្យថា bot នៅក្នុងក្រុម ហើយមានសិទ្ធិផ្ញើឯកសារ។', { code: 'NO_CHAT' });
    throw new EndpointError('សូមបើក chat ជាមួយ bot ហើយចុច Start ជាមុន ទើប bot អាចផ្ញើទៅអ្នកបាន។', { code: 'NO_CHAT' });
  }
  // ☁️ alone: the file came, only its Google Drive copy failed.
  const sent = problems.every((p) => p.startsWith('☁️'));
  if (sent && toGroup) await logActivity(user, 'group.agentfile', group.name ?? String(group.tgId), `${agent.username} · ${excel ? `📊 ${input.month}` : `🖼 ${day}`}`);
  return { sent, problems, progress };
}

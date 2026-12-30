// A group's lottery report settings (super admins; managers of the group,
// with their own logins): on/off, and which login
// and which of its members and agents it follows; plus the logins with their saved agents and members
// to pick from (no API call).

import { agentsOfLogins, loginsOverview } from '../lib/agents.js';
import { autoSendConfig } from '../lib/autosend.js';
import { dailyConfig } from '../lib/daily.js';
import { requireGroup } from '../lib/endpoint.js';
import { getLogin } from '../lib/logins.js';
import { ownsLogin } from '../lib/roles.js';

export default async function (input, ctx) {
  const { user, group, role } = await requireGroup(ctx, input.groupId, 'manage');
  const as = role === 'super' ? 'super' : 'manager';
  const logins = (await loginsOverview(as === 'super' ? {} : { ownerId: user.id })).map((l) => ({ id: l.id, username: l.username, baseUrl: l.baseUrl, enabled: l.enabled, people: l.people }));
  const config = await dailyConfig(group.id);
  // A group following someone else's login: a manager sees it's on, but can't change it.
  const locked = (await Promise.all(config.loginIds.map((id) => getLogin(id)))).some((l) => !ownsLogin(as, user, l));
  // 📤 Auto-send: its settings, and the agents under the group's logins to pick from.
  const autoSend = await autoSendConfig(group.id);
  const agents = (await agentsOfLogins(config.loginIds)).map((a) => ({ id: a.id, username: a.username, nickname: a.nickname }));
  return { config, logins, locked, autoSend: { ...autoSend, setBy: undefined, mine: autoSend.setBy === user.id }, agents };
}

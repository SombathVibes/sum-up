// 📤 Switches a group's 21:00 bank report on or off (super admins), like /sync → 📤.

import { EndpointError } from 'sdk';
import { logActivity } from '../lib/activity.js';
import { setBankAuto } from '../lib/bankauto.js';
import { requireSuper } from '../lib/endpoint.js';
import { getGroup } from '../lib/store.js';

export default async function (input, ctx) {
  const user = await requireSuper(ctx);
  const group = await getGroup(Number(input.groupId));
  if (!group) throw new EndpointError('Unknown group.', { code: 'BAD_GROUP' });
  const on = !!input.on;
  const startsToday = await setBankAuto(group.id, on ? user.id : 0);
  await logActivity(user, 'group.bankauto', group.name ?? String(group.tgId), on ? 'ON · ⏰ 21:00' : 'OFF');
  return { groupId: group.tgId, bankAuto: on, startsToday };
}

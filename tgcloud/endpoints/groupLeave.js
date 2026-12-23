// 🚪 The bot leaves a group, which is then hidden (super admins), like the
// private panel's 🚪. Nothing is deleted: adding the bot back brings it back.

import { EndpointError } from 'sdk';
import { leaveGroup } from '../lib/admin.js';
import { requireSuper } from '../lib/endpoint.js';
import { getGroup } from '../lib/store.js';

export default async function (input, ctx) {
  const user = await requireSuper(ctx);
  const group = await getGroup(Number(input.groupId));
  if (!group) throw new EndpointError('Unknown group.', { code: 'BAD_GROUP' });
  try {
    await leaveGroup(group, user);
  } catch (e) {
    console.error('groupLeave', group.id, e?.stack ?? e);
    throw new EndpointError(`ចាកចេញមិនបាន: ${String(e?.message ?? e).slice(0, 200)}`, { code: 'LEAVE_FAILED' });
  }
  return { groupId: group.tgId };
}

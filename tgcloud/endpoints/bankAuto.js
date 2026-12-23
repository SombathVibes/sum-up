// 📤 A group's daily bank report (super admins): on or off, like /sync → 📤, and
// `time` ('HH:MM' Phnom Penh; left out, it stays as it is).

import { EndpointError } from 'sdk';
import { logActivity } from '../lib/activity.js';
import { bankTime, setBankAuto } from '../lib/bankauto.js';
import { requireSuper } from '../lib/endpoint.js';
import { getGroup } from '../lib/store.js';

export default async function (input, ctx) {
  const user = await requireSuper(ctx);
  const group = await getGroup(Number(input.groupId));
  if (!group) throw new EndpointError('Unknown group.', { code: 'BAD_GROUP' });
  const time = bankTime(input.time ?? group.bankAutoTime);
  if (!time) throw new EndpointError('ម៉ោងមិនត្រឹមត្រូវ។', { code: 'BAD_FIELD', field: 'time' });
  const on = !!input.on;
  const startsToday = await setBankAuto(group.id, on ? user.id : 0, time);
  await logActivity(user, 'group.bankauto', group.name ?? String(group.tgId), on ? `ON · ⏰ ${time}` : 'OFF');
  return { groupId: group.tgId, bankAuto: on, bankAutoTime: time, startsToday };
}

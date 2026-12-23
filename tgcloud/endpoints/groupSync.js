// 🔄 Reads a group's payments again through the sync helper (the group's
// managers), like /sync: `what` is 'today', 'week' or 'month' (with `month`,
// 'YYYY-MM', up to this one). A year is asked for one month at a time, so each
// call stays small.

import { EndpointError } from 'sdk';
import { dayRange, monthKey, monthRange, now, parseMonthKey, today, weekRange } from '../lib/dates.js';
import { requireGroup } from '../lib/endpoint.js';
import { syncRange } from '../lib/sync.js';

export default async function (input, ctx) {
  const { group } = await requireGroup(ctx, input.groupId, 'manage');
  let range;
  if (input.what === 'today') range = dayRange(today());
  else if (input.what === 'week') range = weekRange(today());
  else if (input.what === 'month') {
    const month = parseMonthKey(String(input.month ?? ''));
    if (month && monthKey(month) <= monthKey(today())) range = monthRange(month.y, month.m);
  }
  if (!range) throw new EndpointError('Pick what to sync.', { code: 'BAD_RANGE' });
  try {
    return { count: await syncRange(group, range), lastSyncedAt: now() };
  } catch (e) {
    console.error('groupSync', group.id, e?.stack ?? e);
    throw new EndpointError(`Sync មិនបាន: ${String(e?.message ?? e).slice(0, 200)}`, { code: 'SYNC_FAILED' });
  }
}

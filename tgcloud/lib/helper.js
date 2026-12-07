// Calls to the sync helper (sync-helper/, the sumup-sync Worker).
//
// On Cloudflare a Worker can't fetch another Worker of the same account by
// its workers.dev URL (error 1042), so there it goes through the SYNC_HELPER
// service binding (wrangler.jsonc); elsewhere, by URL.

import { fetch, service } from 'sdk';
import { SYNC_HELPER_SECRET, SYNC_HELPER_URL } from './config.js';

/** POSTs `body` as JSON to the helper's `path` ('/history', '/schedule'); returns the Response. */
export function helperPost(path, body) {
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SYNC_HELPER_SECRET}` },
    body: JSON.stringify(body),
  };
  const bound = service('SYNC_HELPER');
  return bound ? bound.fetch(`${SYNC_HELPER_URL}${path}`, init) : fetch(`${SYNC_HELPER_URL}${path}`, init);
}

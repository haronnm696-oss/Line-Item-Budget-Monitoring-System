import client from './client';
import { apiCache } from './cache';
import { performRead, performWrite } from '../lib/apiResult';

/**
 * Reads from the API through the GET cache (api/cache.js): one request per
 * URL however many components ask at once, and the shared data (/api/me,
 * /api/projects, a project's balancing) served from memory for a few
 * seconds. `force` (retry, refresh) always asks the server, but joins a
 * request already in flight. A failed request rejects with an ApiError.
 */
export function cachedGet(url, { force = false } = {}) {
  return apiCache.get(url, () => performRead(() => client.get(url)), { force });
}

/**
 * Reads from the API. A failed request rejects with an ApiError ("Could not
 * load this data. Please try again.") — there is no sample-data fallback.
 * Without a config it goes through cachedGet (deduped).
 */
export function apiGet(url, config) {
  if (config === undefined) return cachedGet(url);
  return performRead(() => client.get(url, config));
}

/**
 * Writes to the API. Any failure (404, other 4xx, 5xx, network) rejects with
 * an ApiError ("Could not save. Please try again."); a failed write is never
 * reported as saved and never returns sample data. Every write clears the
 * GET cache (api/client.js).
 */
export function apiWrite(method, url, body) {
  return performWrite(() => client.request({ method, url, data: body }));
}

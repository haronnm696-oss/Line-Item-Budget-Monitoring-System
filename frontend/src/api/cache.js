import { createApiCache, isCacheableUrl } from '../lib/apiCache';

/**
 * The app's one GET cache (lib/apiCache.js): /api/me, /api/projects and
 * /api/projects/:id/balancing are kept between pages; every GET made
 * through useApiData / apiGet is deduped. api/client.js clears it after
 * every write (any POST/PUT/PATCH/DELETE, saved or not) and on a 401.
 */
export const apiCache = createApiCache({ isCacheable: isCacheableUrl });

export function invalidateApiCache() {
  apiCache.invalidate();
}

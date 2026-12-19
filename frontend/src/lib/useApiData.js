import { useCallback, useEffect, useState } from 'react';
import { cachedGet } from '../api/http';
import { apiCache } from '../api/cache';
import { apiDataState } from './apiDataState';

/**
 * Loads one API URL with honest states: 'idle' (no URL yet), 'loading',
 * 'error' (with a message and retry) or 'ready'. Never returns sample data.
 * Each result is tagged with the URL and attempt it belongs to, so a result
 * for an old URL is never shown under a new one.
 *
 * Requests go through the GET cache (api/cache.js): two components asking
 * for the same URL share one request, and the shared data (/api/projects,
 * a project's balancing) is shown at once from the last visit while the
 * new data loads (stale-while-revalidate). Any save clears the cache.
 *
 * `retry()` reloads with the loading state; `refresh()` reloads quietly:
 * the current data stays 'ready' (with `refreshing: true`) until the new
 * data arrives, so an open dialog is not unmounted (e.g. "Save and add
 * another" updating the budget totals). Both always ask the server.
 */
export function useApiData(url) {
  const [attempt, setAttempt] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const [result, setResult] = useState(null); // { key, data } | { key, error }
  const key = url ? `${url}#${attempt}` : '';

  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    cachedGet(url, { force: attempt > 0 })
      .then((data) => { if (alive) setResult({ key, data }); })
      .catch((error) => { if (alive) setResult({ key, error }); });
    return () => { alive = false; };
  }, [key, url, attempt]);

  const retry = useCallback(() => { setQuiet(false); setAttempt((value) => value + 1); }, []);
  const refresh = useCallback(() => { setQuiet(true); setAttempt((value) => value + 1); }, []);

  const cached = url ? apiCache.peek(url) : null;
  return { ...apiDataState({ url, key, result, quiet, cached }), retry, refresh };
}

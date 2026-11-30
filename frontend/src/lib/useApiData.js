import { useCallback, useEffect, useState } from 'react';
import { apiGet } from '../api/http';
import { apiDataState } from './apiDataState';

/**
 * Loads one API URL with honest states: 'idle' (no URL yet), 'loading',
 * 'error' (with a message and retry) or 'ready'. Never returns sample data.
 * Each result is tagged with the URL and attempt it belongs to, so a result
 * for an old URL is never shown under a new one.
 *
 * `retry()` reloads with the loading state; `refresh()` reloads quietly:
 * the current data stays 'ready' (with `refreshing: true`) until the new
 * data arrives, so an open dialog is not unmounted (e.g. "Save and add
 * another" updating the budget totals).
 */
export function useApiData(url) {
  const [attempt, setAttempt] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const [result, setResult] = useState(null); // { key, data } | { key, error }
  const key = url ? `${url}#${attempt}` : '';

  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    apiGet(url)
      .then((data) => { if (alive) setResult({ key, data }); })
      .catch((error) => { if (alive) setResult({ key, error }); });
    return () => { alive = false; };
  }, [key, url]);

  const retry = useCallback(() => { setQuiet(false); setAttempt((value) => value + 1); }, []);
  const refresh = useCallback(() => { setQuiet(true); setAttempt((value) => value + 1); }, []);

  return { ...apiDataState({ url, key, result, quiet }), retry, refresh };
}

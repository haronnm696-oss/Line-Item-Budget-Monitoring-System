/**
 * The state useApiData returns for its current request `key` ("url#attempt")
 * and the last `result` ({ key, data } | { key, error }). `quiet` (after
 * refresh()) keeps showing the last data of the same URL as 'ready', with
 * `refreshing: true`, until the new data arrives. `cached` ({ data } | null,
 * from the GET cache, api/cache.js) is shown the same way while the first
 * request for the URL runs (stale-while-revalidate), so a page opened again
 * shows its last data at once instead of a loading state.
 */
export function apiDataState({ url, key, result, quiet, cached = null }) {
  if (!key) return { status: 'idle', data: null, error: null };
  if (result?.key !== key) {
    if (quiet && result && !result.error && String(result.key).startsWith(`${url}#`)) {
      return { status: 'ready', data: result.data, error: null, refreshing: true };
    }
    if (cached) return { status: 'ready', data: cached.data, error: null, refreshing: true };
    return { status: 'loading', data: null, error: null };
  }
  if (result.error) return { status: 'error', data: null, error: result.error };
  return { status: 'ready', data: result.data, error: null };
}

/**
 * The state useApiData returns for its current request `key` ("url#attempt")
 * and the last `result` ({ key, data } | { key, error }). `quiet` (after
 * refresh()) keeps showing the last data of the same URL as 'ready', with
 * `refreshing: true`, until the new data arrives.
 */
export function apiDataState({ url, key, result, quiet }) {
  if (!key) return { status: 'idle', data: null, error: null };
  if (result?.key !== key) {
    if (quiet && result && !result.error && String(result.key).startsWith(`${url}#`)) {
      return { status: 'ready', data: result.data, error: null, refreshing: true };
    }
    return { status: 'loading', data: null, error: null };
  }
  if (result.error) return { status: 'error', data: null, error: result.error };
  return { status: 'ready', data: result.data, error: null };
}

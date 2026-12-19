// A small in-memory cache for GET requests (no library).
//
// - Dedupe: while a GET for a URL is in flight, every other caller of the
//   same URL gets the same promise (one request, however many components ask).
// - Stale-while-revalidate: for the URLs `isCacheable` accepts, the last data
//   is kept so a page can show it at once (peek) while it fetches the new data.
//   Data younger than `freshMs` is served without a new request (two parts of
//   one page that mount a moment apart share one response).
// - invalidate(): after any save. Drops every cached entry and detaches the
//   requests in flight, so data loaded before the save is never served or
//   stored after it.

export const FRESH_MS = 5000;

export function createApiCache({ isCacheable = () => false, freshMs = FRESH_MS, now = () => Date.now() } = {}) {
  const entries = new Map(); // url -> { data, at }
  const inflight = new Map(); // url -> { promise, generation }
  let generation = 0;

  /** The last data for a cacheable URL ({ data, at }), or null. */
  function peek(url) {
    return (url && entries.get(url)) || null;
  }

  function isFresh(url) {
    const entry = peek(url);
    return Boolean(entry) && now() - entry.at < freshMs;
  }

  /**
   * GET `url` through `fetcher()`. `force` skips fresh cached data (a retry
   * or refresh) but still joins a request already in flight since the last
   * invalidate().
   */
  function get(url, fetcher, { force = false } = {}) {
    const running = inflight.get(url);
    if (running && running.generation === generation) return running.promise;
    if (!force && isCacheable(url) && isFresh(url)) return Promise.resolve(peek(url).data);

    const startedIn = generation;
    const promise = Promise.resolve()
      .then(fetcher)
      .then((data) => {
        if (startedIn === generation && isCacheable(url)) entries.set(url, { data, at: now() });
        return data;
      })
      .finally(() => {
        if (inflight.get(url)?.promise === promise) inflight.delete(url);
      });
    inflight.set(url, { promise, generation: startedIn });
    return promise;
  }

  function invalidate() {
    generation += 1;
    entries.clear();
    inflight.clear();
  }

  return { get, peek, isFresh, invalidate };
}

// Paths whose data many pages share: the signed-in user, the project list
// and a project's balancing (budget, spent, available per line item).
const CACHEABLE = [
  /^\/api\/me$/,
  /^\/api\/projects$/,
  /^\/api\/projects\/\d+\/balancing(\?.*)?$/,
];

export function isCacheableUrl(url) {
  return CACHEABLE.some((pattern) => pattern.test(String(url ?? '')));
}

/** A write (anything but GET/HEAD/OPTIONS) may change what the cache holds. */
export function isMutation(method) {
  return !['get', 'head', 'options'].includes(String(method ?? 'get').toLowerCase());
}

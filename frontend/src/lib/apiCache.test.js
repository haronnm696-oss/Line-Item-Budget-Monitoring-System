import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiCache, FRESH_MS, isCacheableUrl, isMutation } from './apiCache.js';
import { apiDataState } from './apiDataState.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = (path) => readFileSync(join(SRC, path), 'utf8');

/** A fetcher that counts its calls and resolves when told to. */
function deferredFetcher() {
  const calls = [];
  const fetcher = () => new Promise((resolve, reject) => { calls.push({ resolve, reject }); });
  return { fetcher, calls };
}

function clock(start = 1000) {
  let time = start;
  return { now: () => time, advance: (ms) => { time += ms; } };
}

test('the shared URLs are cached; other URLs are only deduped', () => {
  assert.equal(isCacheableUrl('/api/me'), true);
  assert.equal(isCacheableUrl('/api/projects'), true);
  assert.equal(isCacheableUrl('/api/projects/12/balancing'), true);
  assert.equal(isCacheableUrl('/api/projects/12/balancing?line_item=4'), true);
  assert.equal(isCacheableUrl('/api/projects/12'), false);
  assert.equal(isCacheableUrl('/api/projects/12/expenses'), false);
  assert.equal(isCacheableUrl('/api/projects?include_archived=1'), false);
  assert.equal(isCacheableUrl(null), false);
});

test('writes are POST, PUT, PATCH and DELETE (any case); reads are not', () => {
  for (const method of ['post', 'PUT', 'patch', 'delete']) assert.equal(isMutation(method), true, method);
  for (const method of ['get', 'GET', 'head', 'options', undefined]) assert.equal(isMutation(method), false, String(method));
});

test('two callers of the same URL at the same time share one request', async () => {
  const cache = createApiCache({ isCacheable: isCacheableUrl });
  const { fetcher, calls } = deferredFetcher();
  const first = cache.get('/api/projects', fetcher);
  const second = cache.get('/api/projects', fetcher);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  calls[0].resolve({ projects: [1] });
  assert.deepEqual(await first, { projects: [1] });
  assert.equal(await second, await first);
});

test('a URL that is not cached is deduped while in flight, then asked again', async () => {
  const cache = createApiCache({ isCacheable: isCacheableUrl });
  let count = 0;
  const fetcher = async () => { count += 1; return { n: count }; };
  await Promise.all([cache.get('/api/projects/1/expenses', fetcher), cache.get('/api/projects/1/expenses', fetcher)]);
  assert.equal(count, 1);
  await cache.get('/api/projects/1/expenses', fetcher);
  assert.equal(count, 2);
  assert.equal(cache.peek('/api/projects/1/expenses'), null);
});

test('stale-while-revalidate: the last data stays readable; fresh data is served without a request', async () => {
  const time = clock();
  const cache = createApiCache({ isCacheable: isCacheableUrl, now: time.now });
  let count = 0;
  const fetcher = async () => { count += 1; return { version: count }; };

  await cache.get('/api/projects/3/balancing', fetcher);
  assert.deepEqual(cache.peek('/api/projects/3/balancing').data, { version: 1 });

  // Within FRESH_MS: no new request.
  time.advance(FRESH_MS - 1);
  assert.deepEqual(await cache.get('/api/projects/3/balancing', fetcher), { version: 1 });
  assert.equal(count, 1);

  // Older: a new request, while peek still has the old data until it lands.
  time.advance(2);
  const next = cache.get('/api/projects/3/balancing', fetcher);
  assert.deepEqual(cache.peek('/api/projects/3/balancing').data, { version: 1 });
  assert.deepEqual(await next, { version: 2 });
  assert.deepEqual(cache.peek('/api/projects/3/balancing').data, { version: 2 });
});

test('force (retry, refresh) always asks the server', async () => {
  const cache = createApiCache({ isCacheable: isCacheableUrl });
  let count = 0;
  const fetcher = async () => { count += 1; return count; };
  await cache.get('/api/projects', fetcher);
  assert.equal(await cache.get('/api/projects', fetcher, { force: true }), 2);
});

test('a failed request is shared by its callers and never cached', async () => {
  const cache = createApiCache({ isCacheable: isCacheableUrl });
  const { fetcher, calls } = deferredFetcher();
  const first = cache.get('/api/projects', fetcher);
  const second = cache.get('/api/projects', fetcher);
  await Promise.resolve();
  calls[0].reject(new Error('Could not load this data. Please try again.'));
  await assert.rejects(first);
  await assert.rejects(second);
  assert.equal(cache.peek('/api/projects'), null);
});

test('invalidate (after any save) drops the data and detaches requests already in flight', async () => {
  const cache = createApiCache({ isCacheable: isCacheableUrl });
  let count = 0;
  await cache.get('/api/projects/3/balancing', async () => ({ spent: 100 }));

  const { fetcher, calls } = deferredFetcher();
  const before = cache.get('/api/projects', fetcher); // started before the save
  await Promise.resolve();

  cache.invalidate();
  assert.equal(cache.peek('/api/projects/3/balancing'), null);

  // A caller after the save does not join the old request.
  const after = cache.get('/api/projects', async () => { count += 1; return { projects: ['new'] }; });
  calls[0].resolve({ projects: ['old'] });
  assert.deepEqual(await before, { projects: ['old'] });
  assert.deepEqual(await after, { projects: ['new'] });
  assert.equal(count, 1);
  // The old response, landing after the save, is not stored.
  assert.deepEqual(cache.peek('/api/projects').data, { projects: ['new'] });
});

test('useApiData shows cached data at once (refreshing) and the new data when it lands', () => {
  const url = '/api/projects';
  const cached = { data: { projects: ['last visit'] } };
  // First render of a page: no result yet, the cache has the last visit.
  assert.deepEqual(apiDataState({ url, key: `${url}#0`, result: null, quiet: false, cached }),
    { status: 'ready', data: { projects: ['last visit'] }, error: null, refreshing: true });
  // Nothing cached: loading (the skeleton).
  assert.equal(apiDataState({ url, key: `${url}#0`, result: null, quiet: false, cached: null }).status, 'loading');
  // The new data replaces it.
  assert.deepEqual(apiDataState({ url, key: `${url}#0`, result: { key: `${url}#0`, data: { projects: ['new'] } }, quiet: false, cached }),
    { status: 'ready', data: { projects: ['new'] }, error: null });
  // An error is shown, never the cached data.
  assert.equal(apiDataState({ url, key: `${url}#0`, result: { key: `${url}#0`, error: new Error('x') }, quiet: false, cached }).status, 'error');
});

test('the axios client clears the cache after every write and on a 401', () => {
  const client = source('api/client.js');
  assert.match(client, /if \(isMutation\(res\.config\?\.method\)\) invalidateApiCache\(\);/);
  assert.match(client, /if \(isMutation\(err\.config\?\.method\) \|\| err\.response\?\.status === 401\) invalidateApiCache\(\);/);
});

test('useApiData and /api/me go through the cache; retry and refresh force a request', () => {
  const hook = source('lib/useApiData.js');
  assert.match(hook, /cachedGet\(url, \{ force: attempt > 0 \}\)/);
  assert.match(hook, /const cached = url \? apiCache\.peek\(url\) : null;/);
  assert.match(source('api/auth.js'), /apiCache\.get\(ENDPOINTS\.me,/);
  assert.match(source('api/http.js'), /if \(config === undefined\) return cachedGet\(url\);/);
});

test('a page refresh with a saved user opens at once; /api/me confirms in the background', () => {
  const auth = source('context/AuthContext.jsx');
  assert.match(auth, /const \[checking, setChecking\] = useState\(\(\) => !readStoredUser\(\)\);/);
  // A 401 still signs out.
  assert.match(auth, /window\.addEventListener\('lib:unauthorized', onUnauthorized\)/);
});

// What the top progress bar (components/TopProgress.jsx) follows: page
// chunks being downloaded (routes/lazyPage.js) and data requests (GETs made
// through api/client.js). Background polls (notification count, menu
// badges) are left out so the bar does not flash every minute.

export function createActivity() {
  let count = 0;
  const listeners = new Set();
  const emit = () => listeners.forEach((listener) => listener(count));

  /** Starts one piece of work; call the returned function when it ends (once). */
  function begin() {
    count += 1;
    emit();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      count -= 1;
      emit();
    };
  }

  /** Counts `promise` as work until it settles; returns the same promise. */
  function track(promise) {
    const end = begin();
    promise.then(end, end);
    return promise;
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { begin, track, subscribe, pending: () => count };
}

export const activity = createActivity();

const BACKGROUND = [
  /^\/api\/notifications(\/unread-count)?(\?.*)?$/,
  /-badges(\?.*)?$/,
  /^\/api\/program\/registrations\/count(\?.*)?$/,
  /^\/sanctum\/csrf-cookie$/,
];

/** True for a GET the bar should show (not a background poll). */
export function showsProgress(method, url) {
  if (String(method ?? 'get').toLowerCase() !== 'get') return false;
  const path = String(url ?? '');
  return !BACKGROUND.some((pattern) => pattern.test(path));
}

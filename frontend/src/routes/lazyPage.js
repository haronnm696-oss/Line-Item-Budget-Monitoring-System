import { lazy } from 'react';
import { activity } from '../lib/loadingActivity';

/**
 * React.lazy with a preload(): the sidebar calls preload() on hover or
 * focus, so the page's chunk is often there before the click. Only a load
 * the page actually waits for moves the top progress bar. A failed
 * preload (no network) is tried again on the next hover; a page that fails
 * to load shows the error boundary's "Reload page" (PageErrorBoundary).
 */
export function lazyPage(load) {
  let promise = null;
  const preload = () => {
    if (!promise) {
      promise = load();
      promise.catch(() => { promise = null; });
    }
    return promise;
  };
  const Page = lazy(() => activity.track(preload()));
  Page.preload = preload;
  return Page;
}

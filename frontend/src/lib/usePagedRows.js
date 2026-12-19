import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PAGE_SIZE, clampPage, lastPageOf, pageSlice, readPage, withPage } from './pagination';

/**
 * One page of a list that arrives whole: the page is kept in the URL
 * (?page=, or `param` when two lists share a screen), cut PAGE_SIZE rows at a
 * time, and kept within the last page. `resetKey` is any value that changes
 * with the list's filters (e.g. `${status}|${search}`): when it changes the
 * list goes back to page 1. `focus` (a row test) opens the page of the row a
 * link points at when the URL has no page.
 *
 * Returns the rows to draw (`shown`) and `pager`, the props for
 * <Pagination {...pager} noun="…" scrollTarget={top} />, where `top` is the
 * caller's ref on the top of the list (kept out of the result so reading
 * `shown` during render is not reading a ref).
 */
export function usePagedRows(rows, { resetKey = '', param = 'page', focus = null } = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const list = Array.isArray(rows) ? rows : [];
  // Without ?page=, the page of the row `focus(row)` picks (e.g. ?request=ID from a notification).
  const focusIndex = focus && !searchParams.get(param) ? list.findIndex(focus) : -1;
  const wanted = focusIndex >= 0 ? Math.floor(focusIndex / PAGE_SIZE) + 1 : readPage(searchParams, param);
  const page = clampPage(wanted, lastPageOf(list.length));

  // A filter change goes back to page 1 (the entry is replaced, not added).
  const lastKey = useRef(resetKey);
  useEffect(() => {
    if (lastKey.current === resetKey) return;
    lastKey.current = resetKey;
    if (readPage(window.location.search, param) > 1) {
      setSearchParams(withPage(window.location.search, 1, param), { replace: true });
    }
  }, [resetKey, param, setSearchParams]);

  // A page change is a history entry, so Back returns to the previous page.
  // With `focus`, page 1 is written out (?page=1) so the focused row's page does not come back.
  const hasFocus = Boolean(focus);
  const onChange = useCallback((next) => {
    const params = withPage(window.location.search, next, param);
    if (next === 1 && hasFocus) params.set(param, '1');
    setSearchParams(params);
  }, [param, hasFocus, setSearchParams]);

  return {
    page,
    shown: pageSlice(list, page, PAGE_SIZE),
    pager: { page, total: list.length, perPage: PAGE_SIZE, onChange },
  };
}

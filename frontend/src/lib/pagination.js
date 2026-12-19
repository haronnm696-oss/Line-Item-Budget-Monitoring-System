/*
 * Numbered pagination for every list of records: PAGE_SIZE rows a page, the
 * page in the URL (?page=2, page 1 has no parameter), back to page 1 whenever
 * a filter or the search changes. The component is
 * components/common/Pagination.jsx; lists loaded whole use usePagedRows
 * (lib/usePagedRows.js).
 *
 * Not paged on purpose (they must be read whole): Form B / LIB table, the
 * items of one purchase request, Balancing query, Quarterly report, LIB
 * checks, the Form B import preview and the Overview "Latest …" cards.
 */

// The one place the page size is set (the server's default, Paging::DEFAULT_PER_PAGE, matches).
export const PAGE_SIZE = 10;

// Page numbers shown at a time: 5 on wide screens, 3 on phones (≤480px).
export const PAGE_WINDOW = 5;
export const PAGE_WINDOW_COMPACT = 3;

/** The page number in a query string: a whole number ≥ 1, else 1. */
export function readPage(search, key = 'page') {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search ?? '');
  const raw = params.get(key) ?? '';
  return /^\d+$/.test(raw) && Number(raw) >= 1 ? Number(raw) : 1;
}

/** The number of pages for `total` rows: at least 1. */
export function lastPageOf(total, perPage = PAGE_SIZE) {
  return Math.max(1, Math.ceil((Number(total) || 0) / perPage));
}

/** A page kept between 1 and the last page (e.g. after rows were removed). */
export function clampPage(page, lastPage) {
  return Math.min(Math.max(1, Number(page) || 1), Math.max(1, lastPage));
}

/** Copy of the query with `page` set (page 1 removes it), other parameters kept. */
export function withPage(search, page, key = 'page') {
  const params = new URLSearchParams(search instanceof URLSearchParams ? search.toString() : search ?? '');
  if (page > 1) params.set(key, String(page));
  else params.delete(key);
  return params;
}

/**
 * Remove `page` from query parameters being changed for a filter or search,
 * so the list starts again at page 1. Changes `params` in place and returns it.
 */
export function resetPage(params, key = 'page') {
  params.delete(key);
  return params;
}

/** "Showing 16–30 of 47": the first and last row number of a page (0–0 when empty). */
export function pageRange(page, perPage, total) {
  const count = Number(total) || 0;
  if (count === 0) return { from: 0, to: 0 };
  const from = (page - 1) * perPage + 1;
  return { from: Math.min(from, count), to: Math.min(page * perPage, count) };
}

/** The rows of one page of a list loaded all at once. */
export function pageSlice(rows, page, perPage = PAGE_SIZE) {
  return (rows ?? []).slice((page - 1) * perPage, page * perPage);
}

/**
 * The page numbers shown: a sliding window of up to `size` pages in a row,
 * centred on the current page and shifted at the ends. Never a "…" gap.
 * 12 pages: page 1 → 1 2 3 4 5, page 7 → 5 6 7 8 9, page 12 → 8 9 10 11 12.
 * The 3-page window always lies inside the 5-page one, so a phone hides the
 * outer numbers of the same list.
 */
export function pageWindow(current, lastPage, size = PAGE_WINDOW) {
  const last = Math.max(1, lastPage);
  const page = clampPage(current, last);
  const count = Math.min(size, last);
  const start = Math.max(1, Math.min(page - Math.floor((count - 1) / 2), last - count + 1));
  return Array.from({ length: count }, (_, index) => start + index);
}

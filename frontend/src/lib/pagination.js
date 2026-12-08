/*
 * Numbered pagination for the Program Leader's lists (Audit log, Approvals,
 * Users and roles): PAGE_SIZE rows a page, the page in the URL (?page=2, page 1 has
 * no parameter), back to page 1 whenever a filter or the search changes.
 * The component is components/common/Pagination.jsx.
 */

// The one place the page size is set (the server's default, Paging::DEFAULT_PER_PAGE, matches).
export const PAGE_SIZE = 10;

/** The page number in a query string: a whole number ≥ 1, else 1. */
export function readPage(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search ?? '');
  const raw = params.get('page') ?? '';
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
export function withPage(search, page) {
  const params = new URLSearchParams(search instanceof URLSearchParams ? search.toString() : search ?? '');
  if (page > 1) params.set('page', String(page));
  else params.delete('page');
  return params;
}

/**
 * Remove `page` from query parameters being changed for a filter or search,
 * so the list starts again at page 1. Changes `params` in place and returns it.
 */
export function resetPage(params) {
  params.delete('page');
  return params;
}

/** "Showing 16–30 of 47": the first and last row number of a page (0–0 when empty). */
export function pageRange(page, perPage, total) {
  const count = Number(total) || 0;
  if (count === 0) return { from: 0, to: 0 };
  const from = (page - 1) * perPage + 1;
  return { from: Math.min(from, count), to: Math.min(page * perPage, count) };
}

/** The rows of one page of a list loaded all at once (Approvals). */
export function pageSlice(rows, page, perPage = PAGE_SIZE) {
  return (rows ?? []).slice((page - 1) * perPage, page * perPage);
}

/**
 * The buttons between Prev and Next: page numbers and 'gap' markers (…).
 * The first and last page and the pages next to the current one are always
 * shown; a gap of a single page shows that page instead of "…".
 * 20 pages on page 5 → [1, 'gap', 4, 5, 6, 'gap', 20].
 */
export function pageItems(current, lastPage, siblings = 1) {
  const last = Math.max(1, lastPage);
  const page = clampPage(current, last);
  const shown = new Set([1, last]);
  for (let n = page - siblings; n <= page + siblings; n += 1) {
    if (n >= 1 && n <= last) shown.add(n);
  }
  const sorted = [...shown].sort((a, b) => a - b);
  const items = [];
  sorted.forEach((n, index) => {
    const previous = sorted[index - 1];
    if (previous != null && n - previous === 2) items.push(previous + 1);
    else if (previous != null && n - previous > 2) items.push('gap');
    items.push(n);
  });
  return items;
}

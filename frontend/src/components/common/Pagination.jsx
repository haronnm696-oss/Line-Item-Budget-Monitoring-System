import { lastPageOf, pageItems, pageRange } from '../../lib/pagination';

/**
 * The footer of a paged list, inside the list's card: "Showing 16–30 of 47
 * entries" on the left; ‹ Prev, page numbers (with … gaps) and Next › on
 * the right. The page controls are left out when everything fits on one
 * page. Narrow screens show "Page 3 of 5" between Prev and Next instead of
 * the numbers.
 *
 * Choosing a page calls onChange(page) and smoothly scrolls `scrollTarget`
 * (a ref to the top of the list) into view. `busy`: a page is loading; the
 * controls stay where they are so the layout does not jump.
 */
export default function Pagination({ page, total, perPage, lastPage = null, noun = 'rows', onChange, scrollTarget = null, busy = false }) {
  const last = lastPage ?? lastPageOf(total, perPage);
  const { from, to } = pageRange(page, perPage, total);

  function go(next) {
    if (next < 1 || next > last || next === page) return;
    onChange(next);
    const target = scrollTarget?.current;
    if (target) {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
  }

  return (
    <div className="pg-foot" aria-busy={busy || undefined}>
      <span className="pg-count" aria-live="polite">
        Showing {from}–{to} of {total} {noun}
      </span>
      {last > 1 && (
        <nav className="pg-nav" aria-label="Pagination">
          <button
            type="button"
            className="pg-btn pg-step"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => go(page - 1)}
          >
            <span aria-hidden="true">‹</span> Prev
          </button>
          <ul className="pg-pages">
            {pageItems(page, last).map((item, index) => (
              item === 'gap' ? (
                <li key={`gap-${index}`} className="pg-gap" aria-hidden="true">…</li>
              ) : (
                <li key={item}>
                  <button
                    type="button"
                    className={`pg-btn${item === page ? ' is-current' : ''}`}
                    aria-current={item === page ? 'page' : undefined}
                    aria-label={`Page ${item}`}
                    onClick={() => go(item)}
                  >
                    {item}
                  </button>
                </li>
              )
            ))}
          </ul>
          <span className="pg-compact">Page {page} of {last}</span>
          <button
            type="button"
            className="pg-btn pg-step"
            aria-label="Next page"
            disabled={page >= last}
            onClick={() => go(page + 1)}
          >
            Next <span aria-hidden="true">›</span>
          </button>
        </nav>
      )}
    </div>
  );
}

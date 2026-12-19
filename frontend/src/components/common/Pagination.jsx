import { PAGE_SIZE, PAGE_WINDOW_COMPACT, lastPageOf, pageRange, pageWindow } from '../../lib/pagination';

/**
 * The footer of a paged list, inside the list's card. Left: "Showing 16–30 of
 * 47 entries". Right: one rounded group with « First, ‹ Previous, up to five
 * page numbers in a row centred on the current page (never "…"), › Next and
 * » Last. The group is left out when everything fits on one page.
 * Phones (≤480px): centred, the count on top without the noun, and below it
 * ‹, up to three numbers and › (no « »).
 *
 * Choosing a page calls onChange(page) and smoothly scrolls `scrollTarget`
 * (a ref to the top of the list) into view. `busy`: a page is loading; the
 * controls stay where they are so the layout does not jump.
 */
export default function Pagination({ page, total, perPage = PAGE_SIZE, lastPage = null, noun = 'rows', onChange, scrollTarget = null, busy = false }) {
  const last = lastPage ?? lastPageOf(total, perPage);
  const { from, to } = pageRange(page, perPage, total);
  const pages = pageWindow(page, last);
  const compact = new Set(pageWindow(page, last, PAGE_WINDOW_COMPACT));
  const atFirst = page <= 1;
  const atLast = page >= last;

  function go(next) {
    if (next < 1 || next > last || next === page) return;
    onChange(next);
    const target = scrollTarget?.current;
    if (target) {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    }
  }

  // aria-disabled (not disabled) keeps the button in the tab order; go() ignores it.
  const step = (label, symbol, target, disabled, wideOnly = false) => (
    <button
      type="button"
      className={`pg-btn${wideOnly ? ' pg-wide' : ''}`}
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={() => go(target)}
    >
      <span aria-hidden="true">{symbol}</span>
    </button>
  );

  return (
    <div className="pg-foot" aria-busy={busy || undefined}>
      <span className="pg-count" aria-live="polite">
        Showing <b>{from}–{to}</b> of <b>{total}</b><span className="pg-noun"> {noun}</span>
      </span>
      {last > 1 && (
        <nav className="pg-nav" aria-label="Pagination">
          {step('First page', '«', 1, atFirst, true)}
          {step('Previous page', '‹', page - 1, atFirst)}
          <span className="pg-divider" aria-hidden="true" />
          <ul className="pg-pages">
            {pages.map((item) => (
              <li key={item} className={compact.has(item) ? undefined : 'pg-wide'}>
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
            ))}
          </ul>
          <span className="pg-divider" aria-hidden="true" />
          {step('Next page', '›', page + 1, atLast)}
          {step('Last page', '»', last, atLast, true)}
        </nav>
      )}
    </div>
  );
}

/**
 * Loading, error ("Try again") and empty states for pages that show real data.
 * Renders children only when the data is ready and not empty. `emptyAction`
 * (optional) is the page's main action button, shown under the empty text
 * when the user can act (e.g. "Record expense").
 */
export default function LoadState({ state, loadingText = 'Loading…', emptyText = 'Nothing to show yet.', isEmpty = false, emptyAction = null, children }) {
  if (state.status === 'idle' || state.status === 'loading') {
    return <div className="program-card pa-empty" aria-busy="true">{loadingText}</div>;
  }
  if (state.status === 'error') {
    return (
      <div className="program-card pa-empty" role="alert">
        <span>{state.error?.message ?? 'Could not load this data. Please try again.'}</span>
        <button type="button" className="program-btn sm" onClick={state.retry}>Try again</button>
      </div>
    );
  }
  if (isEmpty) {
    return (
      <div className="program-card pa-empty">
        <span>{emptyText}</span>
        {emptyAction && <div className="pa-empty-action">{emptyAction}</div>}
      </div>
    );
  }
  return children;
}

import { SkeletonFor } from './Skeleton';

/**
 * Loading, error ("Try again") and empty states for pages that show real data.
 * Renders children only when the data is ready and not empty. The page's main
 * action stays in its header, never repeated in the empty state.
 *
 * While loading it shows a skeleton shaped like the content (`skeleton`:
 * 'table' (default), 'cards', 'kpis' or 'page', see components/Skeleton.jsx),
 * so the layout does not jump when the data arrives; `loadingText` is what
 * screen readers hear.
 */
export default function LoadState({ state, loadingText = 'Loading…', skeleton = 'table', emptyText = 'Nothing to show yet.', isEmpty = false, children }) {
  if (state.status === 'idle' || state.status === 'loading') {
    return <SkeletonFor kind={skeleton} label={loadingText} />;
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
      </div>
    );
  }
  return children;
}

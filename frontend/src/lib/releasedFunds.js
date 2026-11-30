import { ENDPOINTS } from '../api/endpoints';
import { noFundsReleased, recordBlocked } from './releaseRules';
import { useApiData } from './useApiData';

export {
  NO_RELEASE_HINT, chargedToFunder, counterpartLineItems, counterpartOnlyHint, noFundsReleased, recordBlocked, releasedLineText, submitBlockReason,
} from './releaseRules';

/**
 * The project's releases (GET /projects/:id/balancing -> releases):
 * { releases, blocked, recordBlocked, refresh }. `releases` is null until
 * loaded; `blocked` is true while nothing has been released;
 * `recordBlocked` also needs no line item with a counterpart (the
 * counterpart can be spent before a release). Rules: releaseRules.js.
 */
export function useReleases(projectId) {
  const state = useApiData(projectId ? ENDPOINTS.balancing(projectId) : null);
  const releases = state.status === 'ready' ? state.data?.releases ?? null : null;
  const lineItems = state.status === 'ready' ? state.data?.line_items ?? [] : [];

  return {
    releases,
    blocked: noFundsReleased(releases),
    recordBlocked: recordBlocked(releases, lineItems),
    refresh: state.refresh,
  };
}

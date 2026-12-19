import { ENDPOINTS } from '../api/endpoints';
import { noFundsReleased, recordBlocked } from './releaseRules';
import { useApiData } from './useApiData';

export {
  NO_RELEASE_HINT, chargedToFunder, counterpartLineItems, counterpartOnlyHint, noFundsReleased, recordBlocked, releasedLineText, submitBlockReason,
} from './releaseRules';

/**
 * The project's releases (GET /projects/:id/balancing -> releases) and the
 * KPI row's figures (-> kpis, ProjectKpiRow): { releases, kpis, blocked,
 * recordBlocked, refresh }. `releases` and `kpis` are null until
 * loaded; `blocked` is true while nothing has been released;
 * `recordBlocked` also needs no line item with a counterpart (the
 * counterpart can be spent before a release). Rules: releaseRules.js.
 */
export function useReleases(projectId) {
  const state = useApiData(projectId ? ENDPOINTS.balancing(projectId) : null);
  const releases = state.status === 'ready' ? state.data?.releases ?? null : null;
  const lineItems = state.status === 'ready' ? state.data?.line_items ?? [] : [];
  const kpis = state.status === 'ready' ? state.data?.kpis ?? null : null;

  return {
    releases,
    kpis,
    // The first load of the figures (the KPI row shows skeleton values meanwhile).
    loading: state.status === 'loading',
    blocked: noFundsReleased(releases),
    recordBlocked: recordBlocked(releases, lineItems),
    refresh: state.refresh,
  };
}

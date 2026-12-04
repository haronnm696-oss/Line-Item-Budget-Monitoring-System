import { pageUrl } from './leaderOverviewLinks.js';

/**
 * Where each KPI card on the Researcher Overview goes. Every link keeps the
 * project on screen (?project=, read by useAssignedProject).
 */
export function researcherOverviewLinks(projectId) {
  return {
    budget: pageUrl('/budget', {}, projectId),
    spent: pageUrl('/transactions', {}, projectId),
    remaining: pageUrl('/budget', {}, projectId),
    verified: pageUrl('/transactions', {}, projectId),
  };
}

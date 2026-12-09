export function pageUrl(path, params, projectId) {
  const query = new URLSearchParams(params);
  if (projectId) query.set('project', projectId);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * Where each KPI card on the Project Leader Overview goes. Every link keeps
 * the project on screen (?project=, read by useAssignedProject). Nothing
 * waits for the leader's review any more: "In routing" opens that tab of
 * the List of disbursements, "disbursements" the list itself.
 */
export function leaderOverviewLinks(projectId) {
  return {
    budget: pageUrl('/budget', {}, projectId),
    spent: pageUrl('/transactions', {}, projectId),
    remaining: pageUrl('/budget', {}, projectId),
    routing: pageUrl('/disbursements', { tab: 'routing' }, projectId),
    disbursements: pageUrl('/disbursements', {}, projectId),
  };
}

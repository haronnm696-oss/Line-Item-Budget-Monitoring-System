export function pageUrl(path, params, projectId) {
  const query = new URLSearchParams(params);
  if (projectId) query.set('project', projectId);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * Where each KPI card on the Project Leader Overview goes. Every link keeps
 * the project on screen (?project=, read by useAssignedProject).
 */
export function leaderOverviewLinks(projectId) {
  return {
    budget: pageUrl('/budget', {}, projectId),
    spent: pageUrl('/transactions', {}, projectId),
    remaining: pageUrl('/budget', {}, projectId),
    review: pageUrl('/submissions', { tab: 'waiting' }, projectId),
  };
}

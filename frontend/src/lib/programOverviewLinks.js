function pageUrl(path, params, funder) {
  const query = new URLSearchParams(params);
  if (funder) query.set('funder', funder);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * Where each KPI card on the Program Leader Overview goes. `funder` is the
 * selected funding agency id ('' = All funders), the same value the Projects
 * and Approval requests pages read from ?funder=.
 */
export function programOverviewLinks(funder = '') {
  return {
    budget: pageUrl('/program-projects', {}, funder),
    spent: pageUrl('/program-projects', { sort: 'spent', dir: 'desc' }, funder),
    remaining: pageUrl('/program-projects', {}, funder),
    approvals: pageUrl('/program-approvals', { tab: 'pending' }, funder),
  };
}

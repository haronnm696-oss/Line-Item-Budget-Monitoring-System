import { NO_RELEASE_HINT, releasedLineText } from '../lib/releasedFunds';

/**
 * "Released: ₱X · Spent and pending: ₱Y · Left to spend: ₱Z" (funder money,
 * useReleases() in lib/releasedFunds.js). One muted line; nothing while loading.
 */
export function ReleasedLine({ releases }) {
  if (!releases) return null;

  return <p className="program-muted released-line">{releasedLineText(releases)}</p>;
}

/** The hint under a disabled spending button while nothing has been released (the server still decides). */
export function NoReleaseHint({ show }) {
  if (!show) return null;

  return <p className="program-help no-release-hint">{NO_RELEASE_HINT}</p>;
}

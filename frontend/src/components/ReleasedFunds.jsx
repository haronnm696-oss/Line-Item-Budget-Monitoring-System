import { NO_RELEASE_HINT } from '../lib/releasedFunds';

// The funder's releases (released, spent and pending, left to spend) are
// the three cards of the project header (components/ProjectHeader.jsx).

/** The hint under a disabled spending button while nothing has been released (the server still decides). */
export function NoReleaseHint({ show }) {
  if (!show) return null;

  return <p className="program-help no-release-hint">{NO_RELEASE_HINT}</p>;
}

import ProgramPill from '../program/ProgramPill';
import Tip from '../Tip';

/**
 * A row's status badge in a compact list. The row's own explanation
 * (next step, reason, decision) is the badge's tooltip, reachable by
 * hover, tap or keyboard (Tip), not a second line under the badge.
 */
export default function HintBadge({ label, tone, icon, hint }) {
  const pill = <ProgramPill value={label} tone={tone} icon={icon} />;
  return hint ? <Tip plain text={hint}>{pill}</Tip> : pill;
}

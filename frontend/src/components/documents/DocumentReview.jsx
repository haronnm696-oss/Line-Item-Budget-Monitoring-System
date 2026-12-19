import { RETURNED_HINT, reviewActions, reviewByLine, reviewPill } from '../../lib/documentReview';
import ProgramPill from '../program/ProgramPill';
import { useDocumentReview } from './useDocumentReview';

/**
 * The Project Leader's review of a Research Assistant's file: New,
 * Reviewed or Returned (text plus icon), who reviewed it and when, and the
 * note of a returned file. Nothing shows for a file that is not reviewed.
 * `hint`: the Research Assistant's line under a returned file.
 * `compact` (the Documents table): "Reviewed by …" and the hint are the
 * badge's tooltip (and screen-reader text) instead of lines of their own;
 * the note of a returned file still shows.
 */
export function ReviewStatus({ review, hint = false, compact = false }) {
  const pill = reviewPill(review);
  if (!pill) return null;
  const by = reviewByLine(review);
  const showHint = hint && review.status === 'returned';
  const tip = [by, showHint ? RETURNED_HINT : ''].filter(Boolean).join('. ');
  return (
    <div className="doc-review">
      {compact ? (
        <span className="doc-review-pill" title={tip || undefined}>
          <ProgramPill value={pill.label} tone={pill.tone} icon={pill.icon} />
          {tip && <span className="pa-sr-only"> {tip}</span>}
        </span>
      ) : (
        <ProgramPill value={pill.label} tone={pill.tone} icon={pill.icon} />
      )}
      {!compact && by && <div className="project-code">{by}</div>}
      {review.status === 'returned' && review.note && (
        <div className="doc-review-note"><span className="pa-sr-only">Note: </span>{review.note}</div>
      )}
      {!compact && showHint && <div className="ld-hint">{RETURNED_HINT}</div>}
    </div>
  );
}

/** The two review buttons of one document (DocumentList: a record's attachments). */
export default function ReviewActions({ doc, onDone, onError }) {
  const review = useDocumentReview({ onDone, onError });
  const actions = reviewActions(doc);
  if (!actions.markReviewed && !actions.returnWithNote) return null;
  const busy = review.busyId === doc.id;

  return (
    <>
      {actions.markReviewed && (
        <button type="button" className="program-btn sm" disabled={busy} onClick={() => review.markReviewed(doc)}>
          {busy ? 'Saving…' : 'Mark reviewed'}<span className="pa-sr-only"> {doc.file_name}</span>
        </button>
      )}
      {actions.returnWithNote && (
        <button type="button" className="program-btn sm" disabled={busy} onClick={() => review.startReturn(doc)}>
          Return with note<span className="pa-sr-only"> {doc.file_name}</span>
        </button>
      )}
      {review.dialog}
    </>
  );
}

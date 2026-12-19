// The Project Leader's review of a Research Assistant's file
// (POST /documents/:id/review, DocumentReviewService). Information only: it
// never holds up routing or the check. Kept free of JSX so it can be tested.

import { formatDate } from './datetime.js';

/** Status is text plus an icon, never color alone. */
export const REVIEW_STATUS = {
  new: { label: 'New', tone: 'watch', icon: '●' },
  reviewed: { label: 'Reviewed', tone: 'healthy', icon: '✓' },
  returned: { label: 'Returned', tone: 'risk', icon: '↩' },
};

/** The pill of a document's review, or null when the file is not reviewed. */
export function reviewPill(review) {
  if (!review) return null;
  return REVIEW_STATUS[review.status] ?? REVIEW_STATUS.reviewed;
}

/** "Reviewed by Ana Cruz, Dec 1, 2026" / "Returned by Ana Cruz, Dec 1, 2026", or ''. */
export function reviewByLine(review) {
  if (!review || review.status === 'new' || !review.reviewed_by) return '';
  const verb = review.status === 'returned' ? 'Returned' : 'Reviewed';
  const when = review.reviewed_at ? `, ${formatDate(review.reviewed_at)}` : '';
  return `${verb} by ${review.reviewed_by}${when}`;
}

/**
 * The Project Leader's buttons for a document (`can_review` from the
 * server): "Mark reviewed" unless it is reviewed, "Return with note"
 * unless it is returned.
 */
export function reviewActions(doc) {
  if (!doc?.can_review || !doc.review) return { markReviewed: false, returnWithNote: false };
  return {
    markReviewed: doc.review.status !== 'reviewed',
    returnWithNote: doc.review.status !== 'returned',
  };
}

/** What the Research Assistant reads under a returned file. */
export const RETURNED_HINT = 'Upload a corrected file; the new one shows as New. This does not hold up the routing.';

export const RETURN_NOTE_REQUIRED = 'Write a note for the Research Assistant: what to fix or replace.';

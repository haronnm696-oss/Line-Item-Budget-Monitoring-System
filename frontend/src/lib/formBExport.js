import { fetchFormB } from '../api/reports';
import { printHtmlDocument } from './download';
import { formBHtml, formBTitle } from './formBPrint';

/**
 * "Export Form B" (PDF): loads the backend document (GET
 * /api/projects/:id/form-b) and opens the print dialog straight away
 * ("Save as PDF" there). The one Form B export action: the Reports page
 * (where the project page's Export Form B button leads) and the LIB review
 * modal both call it. Rejects when the document cannot be loaded (the
 * caller shows the message).
 */
export async function exportFormBPdf(projectId, escapeHtml) {
  const doc = await fetchFormB(projectId);
  printHtmlDocument(escapeHtml ? formBHtml(doc, escapeHtml) : formBHtml(doc), { title: formBTitle(doc) });
}

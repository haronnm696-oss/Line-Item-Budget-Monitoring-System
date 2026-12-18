import { ENDPOINTS } from './endpoints';
import client from './client';
import { apiGet, apiWrite } from './http';
import { failureMessage, performWrite } from '../lib/apiResult';

const BASE = String(import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

/** Absolute URL of an API path for links and previews (same base as the axios client). */
export function apiUrl(path) {
  return `${BASE}${path}`;
}

/** Documents of a record (expense, payroll batch, purchase request, approval). */
export function fetchDocuments(type, id) {
  const url = {
    expense: ENDPOINTS.expenseDocuments,
    payroll: ENDPOINTS.payrollBatchDocuments,
    purchase_request: ENDPOINTS.purchaseRequestDocuments,
    approval: ENDPOINTS.approvalDocuments,
  }[type]?.(id);
  return url ? apiGet(url) : Promise.resolve({ documents: [] });
}

/**
 * POST /api/projects/:id/budget-requests. A liquidation goes as multipart
 * with files[]; the others as JSON. The server's 422 messages are kept on
 * the rejected error (error.response.data.errors).
 */
export function submitBudgetRequest(projectId, fields, files = []) {
  return postWithFiles(ENDPOINTS.budgetRequests(projectId), fields, files);
}

/**
 * POST /api/budget-requests/:id/resubmit: a returned request, edited. The
 * type stays; removeDocumentIds are documents the maker deletes.
 */
export function resubmitBudgetRequest(id, fields, files = [], removeDocumentIds = []) {
  return postWithFiles(ENDPOINTS.resubmitBudgetRequest(id), { ...fields, remove_document_ids: removeDocumentIds }, files);
}

/** POST /api/budget-requests/:id/withdraw: the maker closes a returned request. */
export function withdrawBudgetRequest(id) {
  return apiWrite('post', ENDPOINTS.withdrawBudgetRequest(id));
}

/**
 * POST /api/projects/:id/lib/submit: the Project Leader sends the LIB to the
 * Program Leader: JSON { note }, never a file (the encoded line items are
 * the Form B; the server refuses an upload).
 */
export function submitLib(projectId, note) {
  return performWrite(() => client.post(ENDPOINTS.libSubmit(projectId), { note: note || null }));
}

/**
 * Form B import: the preview (dry run, nothing saved) or, with `confirm`,
 * the import. The file is sent both times: the server reads and checks it
 * again and never takes rows from the browser.
 */
export function sendFormBImport(projectId, file, { confirm = false, mode = 'add' } = {}) {
  const form = new FormData();
  form.append('file', file);
  // add (to the current draft) or replace (its line items), FormBImportService.
  form.append('mode', mode);
  if (confirm) form.append('confirm', '1');
  return performWrite(() => client.post(ENDPOINTS.lineItemsImport(projectId), form));
}

/** The Form B import template (lib-form-b-template.csv): { blob, filename }. */
export async function downloadFormBTemplate(projectId) {
  const response = await client.get(ENDPOINTS.lineItemsImportTemplate(projectId), { responseType: 'blob' });
  const match = /filename="?([^";]+)"?/i.exec(response.headers?.['content-disposition'] ?? '');
  return { blob: response.data, filename: match?.[1] ?? 'lib-form-b-template.csv' };
}

/** JSON without files; multipart (arrays as key[]) with files[]. */
function postWithFiles(url, fields, files) {
  if (files.length === 0) return performWrite(() => client.post(url, fields));

  const form = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    if (Array.isArray(value)) value.forEach((item) => form.append(`${key}[]`, item));
    else if (value !== '' && value != null) form.append(key, value);
  });
  files.forEach((file) => form.append('files[]', file));
  return performWrite(() => client.post(url, form));
}

/** The server's JSON body of a failed request (ApiError keeps axios's error as cause). */
function errorData(error) {
  return error?.response?.data ?? error?.cause?.response?.data ?? null;
}

/** First server message for a failed request (validation or other), else the fallback. */
export function errorText(error, fallback) {
  const status = error?.response?.status ?? error?.cause?.response?.status ?? 0;
  return failureMessage(errorData(error), status, fallback);
}

/** Field -> first message, from a 422 response. */
export function fieldErrors(error) {
  const errors = errorData(error)?.errors ?? {};
  return Object.fromEntries(Object.entries(errors).map(([key, list]) => [key, Array.isArray(list) ? list[0] : String(list)]));
}

import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { apiUrl, errorText } from '../../api/leader';
import { apiWrite } from '../../api/http';
import { useAuth } from '../../context/AuthContext';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { RECORD_PAGE } from '../../lib/assistantStatus';
import { formatDate } from '../../lib/datetime';
import { pageSlice } from '../../lib/pagination';
import { normalizeRole } from '../../lib/roles';
import { SHARED_DOCUMENT_TYPES, canAddDocument, uploaderText } from '../../lib/sharedRecords';
import LoadState from '../../components/LoadState';
import ProjectHeader from '../../components/ProjectHeader';
import Pagination from '../../components/common/Pagination';
import ProjectDocumentsSection from '../../components/projects/ProjectDocumentsSection';
import AddDocumentDialog from '../../components/assistant/AddDocumentDialog';
import ConfirmDialog from '../../components/assistant/ConfirmDialog';
import ReviewActions, { ReviewStatus } from '../../components/documents/DocumentReview';

const DOCUMENT_TYPES = [
  ['', 'All document types'],
  ['receipt', 'Receipt'],
  ['invoice', 'Invoice'],
  ['quotation', 'Quotation'],
  ['payroll_file', 'Payroll file'],
  ...SHARED_DOCUMENT_TYPES.filter(([value]) => !['receipt', 'invoice', 'quotation'].includes(value)),
  ['other', 'Other'],
];
const RECORDS = [
  ['', 'All records'],
  ['expense', 'Expenses'],
  ['purchase_request', 'Purchase requests'],
  ['payroll', 'Payroll'],
  ['project', 'Added with "Add document"'],
];
const TYPE_LABEL = Object.fromEntries(DOCUMENT_TYPES);
const DOCUMENTS_PER_PAGE = 8;

function sizeLabel(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/**
 * Documents (Research Assistant and Project Leader, the same page): every
 * document of the project's expenses, purchase requests and payroll, and the
 * files either of them added with "Add document", with type and record
 * filters in the URL, who uploaded each one (name and role) and when, an
 * inline preview (image / PDF) and download. Only the uploader deletes a
 * document (after a confirmation). ?doc= (from a notification) selects one.
 *
 * Review: each file a Research Assistant uploaded shows the Project
 * Leader's review (New, Reviewed, or Returned with the note). The Project
 * Leader marks it reviewed or returns it with a note (confirmed); the
 * Research Assistant reads the note and uploads a corrected file (New
 * again). It never holds up routing or the check.
 */
export default function Documents() {
  const { user } = useAuth();
  const role = normalizeRole(user);
  const picker = useAssignedProject();
  const { get, update } = useUrlQuery();
  const documentType = DOCUMENT_TYPES.some(([value]) => value === get('type')) ? get('type') : '';
  const recordType = RECORDS.some(([value]) => value === get('record')) ? get('record') : '';
  // undefined: nothing chosen yet, so the document named by ?doc= shows.
  const [chosen, setChosen] = useState(undefined);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const top = useRef(null);

  const query = new URLSearchParams({
    ...(documentType ? { document_type: documentType } : {}),
    ...(recordType ? { record: recordType } : {}),
  }).toString();
  const list = useApiData(picker.projectId ? `${ENDPOINTS.projectDocuments(picker.projectId)}${query ? `?${query}` : ''}` : null);
  const documents = Array.isArray(list.data?.documents) ? list.data.documents : [];
  const filtered = Boolean(documentType || recordType);
  // The document a notification points at, and the page it is on.
  const focusId = Number(get('doc')) || null;
  const focusIndex = focusId ? documents.findIndex((doc) => doc.id === focusId) : -1;
  const focusPage = focusIndex >= 0 ? Math.floor(focusIndex / DOCUMENTS_PER_PAGE) + 1 : 1;
  const page = Math.max(1, Number(get('page')) || focusPage);
  const last = Math.max(1, Math.ceil(documents.length / DOCUMENTS_PER_PAGE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(documents, currentPage, DOCUMENTS_PER_PAGE);
  const previewable = (doc) => doc && doc.available !== false && (doc.mime === 'application/pdf' || String(doc.mime).startsWith('image/'));
  const focused = focusIndex >= 0 && previewable(documents[focusIndex]) ? documents[focusIndex] : null;
  const preview = chosen === undefined ? focused : chosen;
  const setPreview = (doc) => setChosen(doc);

  function recordLink(record) {
    const page = RECORD_PAGE[record.type];
    return `${page}?project=${picker.projectId}&open=${record.type}-${record.id}`;
  }

  async function remove(reason, fail) {
    const doc = removing;
    setBusy(true);
    try {
      await apiWrite('delete', ENDPOINTS.document(doc.id));
      setRemoving(null);
      setPreview(null);
      setNotice({ tone: 'ok', text: `Deleted ${doc.file_name}.` });
      list.retry();
    } catch (error) {
      fail({}, errorText(error, 'Could not delete the document. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ld-page" ref={top}>
      <ProjectHeader project={picker.project} page="Documents" />
      <div className="pl-head">
        <div>
          <h2 className="page-h2">Documents</h2>
        </div>
        {picker.projectId && canAddDocument(role) && (
          <div className="pl-head-actions">
            <button type="button" className="program-btn primary" onClick={() => { setNotice(null); setAdding(true); }}>Add document</button>
          </div>
        )}
      </div>

      {notice && <div className={`program-banner ${notice.tone}`} role="status" aria-live="polite">{notice.text}</div>}

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <div className="program-filter-row ld-controls">
          <div className="program-field">
            <label htmlFor="ra-doc-type">Document type</label>
            <select id="ra-doc-type" className="program-select" value={documentType} onChange={(event) => { setPreview(null); update({ type: event.target.value, page: '' }); }}>
              {DOCUMENT_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className="program-field">
            <label htmlFor="ra-doc-record">Record</label>
            <select id="ra-doc-record" className="program-select" value={recordType} onChange={(event) => { setPreview(null); update({ record: event.target.value, page: '' }); }}>
              {RECORDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {filtered && (
            <button type="button" className="program-btn" onClick={() => { setPreview(null); update({ type: '', record: '', page: '' }); }}>Clear filters</button>
          )}
        </div>

        <LoadState
          state={list}
          loadingText="Loading documents…"
          emptyText={filtered ? 'No document matches these filters.' : 'No documents yet. Use "Add document", or attach receipts and quotations when you encode.'}
          isEmpty={documents.length === 0}
        >
          <div className="pl-row pl-row-main ra-docs-layout">
            <section className="program-card ld-list-card">
              <div className="ra-table-scroll">
                <table className="program-table ld-table ra-table ra-doc-table">
                  <caption className="pa-sr-only">Every document of this project</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="ra-doc-name-head">Document</th>
                      <th scope="col" className="ra-doc-type-head">Type</th>
                      <th scope="col" className="ra-doc-record-head">Record</th>
                      <th scope="col" className="ra-doc-review-head">Review</th>
                      <th scope="col" className="ra-doc-by-head">Uploaded by</th>
                      <th scope="col" className="ra-doc-date-head num">Date uploaded</th>
                      <th scope="col" className="ra-doc-actions-head">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((doc) => {
                      const missing = doc.available === false;
                      const canPreview = previewable(doc);
                      const showing = preview?.id === doc.id;
                      return (
                        <tr key={doc.id} className={showing ? 'ra-doc-on' : ''}>
                          <td data-label="Document" className="ra-doc-name-cell">
                            <div className="ld-doc-main">
                              <b title={doc.file_name}>{doc.file_name}</b>
                              <span>{sizeLabel(doc.size)}</span>
                            </div>
                          </td>
                          <td data-label="Type" className="ra-doc-type-cell">{TYPE_LABEL[doc.document_type] ?? doc.document_type}</td>
                          <td data-label="Record" className="ra-doc-record-cell">
                            {doc.record ? (
                              <div className="ra-doc-record" title={`${doc.record.reference} · ${doc.record.title}`}>
                                <Link to={recordLink(doc.record)}>{doc.record.reference}</Link> · {doc.record.title}
                              </div>
                            ) : doc.shared ? <span>Project (shared)</span> : <span className="muted">—</span>}
                          </td>
                          <td data-label="Review" className="ra-doc-review-cell">
                            {doc.review ? <ReviewStatus review={doc.review} hint={!doc.can_review} /> : <span className="muted">—</span>}
                          </td>
                          <td data-label="Uploaded by" className="ra-doc-by-cell"><div className="ra-doc-record" title={uploaderText(doc)}>{uploaderText(doc)}</div></td>
                          <td data-label="Date uploaded" className="num ra-doc-date-cell">{formatDate(doc.uploaded_at)}</td>
                          <td data-label="Actions" className="ra-doc-actions-cell">
                            <div className="ld-doc-actions">
                              <ReviewActions
                                doc={doc}
                                onDone={(text) => { setNotice({ tone: 'ok', text }); list.retry(); }}
                                onError={(text) => setNotice({ tone: 'error', text })}
                              />
                              {canPreview && (
                                <button type="button" className="program-btn sm" aria-pressed={showing} onClick={() => setPreview(showing ? null : doc)}>
                                  {showing ? 'Hide' : 'Preview'}
                                </button>
                              )}
                              {missing
                                ? <span className="ld-file-missing" role="note"><span aria-hidden="true">⊘</span> File not available</span>
                                : <a className="program-btn sm" href={apiUrl(doc.download_url)}>Download</a>}
                              {doc.can_delete && (
                                <button type="button" className="program-btn sm danger" onClick={() => { setNotice(null); setRemoving(doc); }}>
                                  Delete<span className="pa-sr-only"> {doc.file_name}</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination page={currentPage} total={documents.length} perPage={DOCUMENTS_PER_PAGE} noun="documents" scrollTarget={top} onChange={(next) => update({ page: next > 1 ? String(next) : '' })} />
            </section>

            <section className="program-card ra-preview-card" aria-live="polite">
              <div className="program-card-head">
                <div>
                  <div className="program-card-title">Preview</div>
                  {preview && <div className="program-card-sub">{preview.file_name}</div>}
                </div>
              </div>
              {preview ? (
                <div className="ld-preview">
                  {String(preview.mime).startsWith('image/') ? (
                    <img src={apiUrl(`${preview.download_url}?inline=1`)} alt={preview.file_name} />
                  ) : (
                    <iframe src={apiUrl(`${preview.download_url}?inline=1`)} title={`Preview of ${preview.file_name}`} />
                  )}
                </div>
              ) : (
                <p className="ld-empty">Nothing selected</p>
              )}
            </section>
          </div>
        </LoadState>
        {/* MOA and Forms A/B/C: preview and download (the Program Leader uploads). */}
        {picker.projectId && <div style={{ marginTop: 14 }}><ProjectDocumentsSection key={picker.projectId} projectId={picker.projectId} /></div>}
      </LoadState>

      {adding && picker.projectId && (
        <AddDocumentDialog
          projectId={picker.projectId}
          onClose={() => setAdding(false)}
          onSaved={(text) => { setAdding(false); setNotice({ tone: 'ok', text }); list.retry(); }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Delete this document?"
          body={`${removing.file_name} is removed for everyone on the project. This cannot be undone.`}
          confirmLabel="Delete document"
          busyLabel="Deleting…"
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={remove}
        />
      )}
    </div>
  );
}

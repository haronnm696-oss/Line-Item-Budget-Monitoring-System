import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ENDPOINTS } from '../../api/endpoints';
import { apiUrl } from '../../api/leader';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import { useUrlQuery } from '../../lib/useUrlQuery';
import { RECORD_PAGE } from '../../lib/assistantStatus';
import { formatDate } from '../../lib/datetime';
import { pageSlice } from '../../lib/pagination';
import LoadState from '../../components/LoadState';
import ProjectLine from '../../components/ProjectLine';
import Pagination from '../../components/common/Pagination';
import ProjectDocumentsSection from '../../components/projects/ProjectDocumentsSection';

const DOCUMENT_TYPES = [
  ['', 'All document types'],
  ['receipt', 'Receipt'],
  ['invoice', 'Invoice'],
  ['quotation', 'Quotation'],
  ['payroll_file', 'Payroll file'],
  ['other', 'Other'],
];
const RECORDS = [
  ['', 'All records'],
  ['expense', 'Expenses'],
  ['purchase_request', 'Purchase requests'],
  ['payroll', 'Payroll'],
];
const TYPE_LABEL = Object.fromEntries(DOCUMENT_TYPES);
const DOCUMENTS_PER_PAGE = 8;

function sizeLabel(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/**
 * Documents (Research Assistant): every document of the project's
 * expenses, purchase requests and payroll, with type and record filters in
 * the URL, an inline preview (image / PDF) and download.
 */
export default function Documents() {
  const picker = useAssignedProject({ role: 'research-assistant' });
  const { get, update } = useUrlQuery();
  const documentType = DOCUMENT_TYPES.some(([value]) => value === get('type')) ? get('type') : '';
  const recordType = RECORDS.some(([value]) => value === get('record')) ? get('record') : '';
  const [preview, setPreview] = useState(null);
  const top = useRef(null);

  const query = new URLSearchParams({
    ...(documentType ? { document_type: documentType } : {}),
    ...(recordType ? { record: recordType } : {}),
  }).toString();
  const list = useApiData(picker.projectId ? `${ENDPOINTS.projectDocuments(picker.projectId)}${query ? `?${query}` : ''}` : null);
  const documents = Array.isArray(list.data?.documents) ? list.data.documents : [];
  const filtered = Boolean(documentType || recordType);
  const page = Math.max(1, Number(get('page')) || 1);
  const last = Math.max(1, Math.ceil(documents.length / DOCUMENTS_PER_PAGE));
  const currentPage = Math.min(page, last);
  const shown = pageSlice(documents, currentPage, DOCUMENTS_PER_PAGE);

  function recordLink(record) {
    const page = RECORD_PAGE[record.type];
    return `${page}?project=${picker.projectId}&open=${record.type}-${record.id}`;
  }

  return (
    <div className="ld-page" ref={top}>
      <div className="pl-head">
        <div>
          <h1 className="program-h1">Documents</h1>
          <ProjectLine picker={picker} />
        </div>
      </div>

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
          emptyText={filtered ? 'No document matches these filters.' : 'No documents yet. Attach receipts and quotations when you encode.'}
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
                      <th scope="col" className="ra-doc-date-head num">Date uploaded</th>
                      <th scope="col" className="ra-doc-actions-head">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((doc) => {
                      const missing = doc.available === false;
                      const canPreview = !missing && (doc.mime === 'application/pdf' || String(doc.mime).startsWith('image/'));
                      const showing = preview?.id === doc.id;
                      return (
                        <tr key={doc.id} className={showing ? 'ra-doc-on' : ''}>
                          <td data-label="Document" className="ra-doc-name-cell">
                            <div className="ld-doc-main">
                              <b title={doc.file_name}>{doc.file_name}</b>
                              <span>{sizeLabel(doc.size)}{doc.uploaded_by ? ` · ${doc.uploaded_by.name}` : ''}</span>
                            </div>
                          </td>
                          <td data-label="Type" className="ra-doc-type-cell">{TYPE_LABEL[doc.document_type] ?? doc.document_type}</td>
                          <td data-label="Record" className="ra-doc-record-cell">
                            {doc.record ? (
                              <div className="ra-doc-record" title={`${doc.record.reference} · ${doc.record.title}`}>
                                <Link to={recordLink(doc.record)}>{doc.record.reference}</Link> · {doc.record.title}
                              </div>
                            ) : <span className="muted">—</span>}
                          </td>
                          <td data-label="Date uploaded" className="num ra-doc-date-cell">{formatDate(doc.uploaded_at)}</td>
                          <td data-label="Actions" className="ra-doc-actions-cell">
                            <div className="ld-doc-actions">
                              {canPreview && (
                                <button type="button" className="program-btn sm" aria-pressed={showing} onClick={() => setPreview(showing ? null : doc)}>
                                  {showing ? 'Hide' : 'Preview'}
                                </button>
                              )}
                              {missing
                                ? <span className="ld-file-missing" role="note"><span aria-hidden="true">⊘</span> File not available</span>
                                : <a className="program-btn sm" href={apiUrl(doc.download_url)}>Download</a>}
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
    </div>
  );
}

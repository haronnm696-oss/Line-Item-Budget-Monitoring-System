import { useState } from 'react';
import { ENDPOINTS } from '../../api/endpoints';
import { fieldErrors } from '../../api/leader';
import client from '../../api/client';
import { performWrite } from '../../lib/apiResult';
import { errorList } from '../../lib/formErrors';
import { SHARED_DOCUMENT_TYPES } from '../../lib/sharedRecords';
import { useSubmitErrors } from '../../lib/useSubmitErrors';
import { Dialog, Field } from '../program/ProjectSetup';
import ErrorSummary from '../ErrorSummary';
import FileField from '../FileField';

/**
 * "Add document" (Documents page): the Research Assistant or the Project
 * Leader shares a file with the other (PDF, JPG or PNG, up to 5 MB),
 * attached to the project (POST /api/projects/:id/documents). The other
 * side is notified; only the uploader can delete it later.
 */
export default function AddDocumentDialog({ projectId, onClose, onSaved }) {
  const [type, setType] = useState('');
  const [file, setFile] = useState(null);
  const [fileProblem, setFileProblem] = useState(null);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const problems = useSubmitErrors({ document_type: type, file }, () => {
    const next = {};
    if (!type) next.document_type = 'Choose the document type.';
    if (fileProblem) next.file = fileProblem;
    else if (!file) next.file = 'Choose a file.';
    return next;
  });
  const { errors } = problems;

  async function submit(event) {
    event.preventDefault();
    if (busy || !problems.check()) return;

    const body = new FormData();
    body.append('file', file);
    body.append('document_type', type);
    setBusy(true);
    try {
      await performWrite(() => client.post(ENDPOINTS.projectDocuments(projectId), body));
    } catch (failure) {
      const fields = fieldErrors(failure);
      problems.fail(fields, Object.keys(fields).length ? '' : (failure?.cause?.response?.data?.message || 'Could not save. Please try again.'));
      setBusy(false);
      return;
    }
    setBusy(false);
    onSaved(`${file.name} uploaded.`);
  }

  return (
    <Dialog title="Add document" labelId="ra-add-doc-title" busy={busy} onClose={onClose}>
      <form className="pu-form" onSubmit={submit} noValidate>
        <div className="program-form-grid">
          <Field id="ra-add-doc-type" label="Document type" required error={errors.document_type}>
            {(a11y) => (
              <select {...a11y} className="program-select" value={type} disabled={busy} onChange={(event) => setType(event.target.value)}>
                <option value="">Choose a type</option>
                {SHARED_DOCUMENT_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            )}
          </Field>
          <div className="program-field full">
            <FileField
              id="ra-add-doc-file"
              label="File"
              required
              disabled={busy}
              onPreparing={setPreparing}
              error={fileProblem || errors.file}
              onChange={(prepared, problem) => { setFile(prepared); setFileProblem(problem); }}
            />
          </div>
        </div>
        <p className="ld-hint">The Research Assistant and the Project Leader both see it. Only you can delete it.</p>
        <ErrorSummary
          errors={errorList([['document_type', 'ra-add-doc-type', 'Document type'], ['file', 'ra-add-doc-file', 'File']], errors)}
          message={problems.message}
          attempt={problems.attempt}
          busy={busy}
        />
        <div className="program-modal-actions">
          <button type="button" className="program-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="program-btn primary" disabled={busy || preparing}>{busy ? 'Uploading…' : preparing ? 'Preparing…' : 'Upload'}</button>
        </div>
      </form>
    </Dialog>
  );
}

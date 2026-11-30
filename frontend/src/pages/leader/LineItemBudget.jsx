import { ENDPOINTS } from '../../api/endpoints';
import { useApiData } from '../../lib/useApiData';
import { useAssignedProject } from '../../lib/useAssignedProject';
import { notAssignedText } from '../../lib/myProjects';
import LoadState from '../../components/LoadState';
import FormBTable from '../../components/projects/FormBTable';
import { LibEditor, LibSummary } from '../../components/projects/LibSection';
import { libPageView } from '../../lib/libStatus';

/**
 * Line-item budget. The view follows the LIB status from GET
 * /projects/:id/lib (libPageView), never a guess: Draft or Returned, the
 * Project Leader prepares it here (LibEditor: Form B, Add / Edit / Remove,
 * Submit for approval), also with no line items yet; Submitted, the same
 * Form B read-only. Approved: the same grouped Form B table as the
 * Researcher's Budget page (components/projects/FormBTable: category →
 * cost type → expense group → items, with the computation line and
 * sub-totals), plus Spent, Pending and Available per line item from the
 * balancing query (ProjectFinancialService::balancing).
 */
export default function LineItemBudget() {
  const picker = useAssignedProject();
  const lib = useApiData(picker.projectId ? ENDPOINTS.lib(picker.projectId) : null);
  const view = libPageView(lib.data?.lib?.status);
  const approved = view === 'balances';
  const url = picker.projectId && approved ? ENDPOINTS.balancing(picker.projectId) : null;
  const balancing = useApiData(url);
  const rows = Array.isArray(balancing.data?.line_items) ? balancing.data.line_items : [];
  const formB = lib.data?.form_b ?? null;
  const sections = Array.isArray(formB?.sections) ? formB.sections : [];

  return (
    <div className="ld-page">
      <div className="pl-head">
        <div>
          <h1 className="program-h1">Line-item budget</h1>
          {picker.project && (
            <p className="program-sub">{`${picker.project.title} · ${picker.project.code}`}</p>
          )}
        </div>
      </div>

      <LoadState state={picker.state} emptyText={notAssignedText(picker.role)} isEmpty={picker.state.status === 'ready' && !picker.project}>
        <LoadState state={lib} loadingText="Loading the Line-Item Budget…">
        {!approved ? (
          // Draft / Returned: editable; Submitted: read-only (LibEditor reads lib.can_edit).
          view && <LibEditor projectId={picker.projectId} state={lib} projectCode={picker.project?.code ?? ''} onChanged={picker.state.retry} />
        ) : (
        <>
        {/* Approved: the same LIB summary, read-only (the status chip is on it). */}
        <LibSummary lib={lib.data.lib} labels={formB?.labels} />
        <LoadState state={balancing} loadingText="Loading line items…" emptyText="No line items yet." isEmpty={sections.length === 0}>
          <section className="program-card">
            <div className="program-card-head">
              <div>
                <div className="program-card-title">Line-item budget (Form B)</div>
              </div>
            </div>
            <FormBTable formB={formB} balances={rows} />
          </section>
        </LoadState>
        </>
        )}
        </LoadState>
      </LoadState>
    </div>
  );
}

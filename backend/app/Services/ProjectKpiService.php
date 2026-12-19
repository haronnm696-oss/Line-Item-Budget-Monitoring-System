<?php

namespace App\Services;

use App\Models\Expense;
use App\Models\Project;

/**
 * The project KPI row shown under the project header on every project page
 * (frontend components/ProjectKpiRow.jsx): Total budget (funder share +
 * counterpart), Total spent, Remaining balance and In routing. Nothing is
 * computed here: the figures are ProjectFinancialService's and the routing
 * list is DisbursementRoutingService's, so every page and role reads the
 * same numbers. The releases card uses ProjectFinancialService::releaseSummary.
 */
class ProjectKpiService
{
    public function __construct(
        private ProjectFinancialService $financials,
        private DisbursementRoutingService $routing
    ) {
    }

    public function kpis(Project $project): array
    {
        $project->loadMissing('fundingAgency');
        $metrics = $this->financials->financials($project);
        $totals = $this->financials->fundingTotals($project);
        $routing = $this->routing->inRouting($project);

        return [
            'total_budget' => $metrics['budget'],
            // Sums of the line items (no separately typed figure).
            'funder_share' => $totals['funder'],
            'counterpart' => $totals['implementing_agency'],
            'total_spent' => $metrics['spent'],
            'remaining' => $metrics['remaining'],
            'utilization_pct' => $metrics['utilization_pct'],
            // Purchase requests and payroll moving through the offices.
            'in_routing' => count($routing),
            'in_routing_amount' => round((float) collect($routing)->sum('amount'), 2),
            // Older expenses submitted or approved before routing, waiting for
            // their check (with in_routing: the Research Assistant's Tracking count).
            'awaiting_check' => Expense::query()
                ->where('project_id', $project->id)
                ->whereIn('workflow_status', ExpenseWorkflowService::AWAITING_CHECK)
                ->count(),
            // Who the two shares belong to (the Total budget line).
            'funder' => ProjectFinancialService::sourceLabels($project)['funder'],
            'implementing_agency' => ProjectFinancialService::implementingAgencyName($project),
        ];
    }
}

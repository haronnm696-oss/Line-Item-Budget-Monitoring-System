<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\LibCategory;
use App\Models\Project;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Line items that need fixing (LibIssueService): worked out live from the
 * saved Draft / Returned LIB, shown in Form B, blocking submit, and the
 * Form B import that saves such rows (Add or Replace).
 *
 * Fixture: WF-001 with "Supplies" MOOE 500,000 (funder, no computation).
 * Here the LIB is a draft with a grant and total budget of 500,000, so it
 * starts with no issue at all.
 */
class LibIssuesTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private const HEADER = 'category,cost_type,expense_group,sub_group,item,quantity,rate,paid,periods,msu_counterpart';

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_DRAFT, 'funding_agency_amount' => 500000, 'total_approved_budget' => 500000]));
        $this->actingAs($this->projectLeader);
    }

    private function item(array $attributes): LibCategory
    {
        return AuditLogger::muted(fn () => LibCategory::create(array_merge([
            'project_id' => $this->project->id,
            'category_type' => 'MOOE',
            'cost_type' => 'Direct',
            'expense_group' => 'Utilities',
            'line_item_name' => 'Electricity',
            'unit_description' => 'Electricity',
            'quantity' => 1,
            'rate' => 0,
            'implementing_agency_amount' => 0,
            'funder_amount' => 0,
        ], $attributes)));
    }

    private function lib(): \Illuminate\Testing\TestResponse
    {
        return $this->getJson("/api/projects/{$this->project->id}/lib")->assertOk();
    }

    /** Every Form B line item by name => its issues. */
    private function issuesByName(array $formB): array
    {
        $out = [];
        foreach ($formB['sections'] as $section) {
            foreach ($section['cost_types'] as $cost) {
                foreach ($cost['groups'] as $group) {
                    foreach (array_merge($group['items'], ...array_column($group['subgroups'], 'items')) as $row) {
                        $out[$row['name'] . '#' . $row['id']] = array_column($row['issues'], 'code');
                    }
                }
            }
        }

        return $out;
    }

    private function csv(array $rows): UploadedFile
    {
        return UploadedFile::fake()->createWithContent('form-b.csv', implode("\r\n", array_merge([self::HEADER], $rows)) . "\r\n");
    }

    private function importUrl(): string
    {
        return "/api/projects/{$this->project->id}/line-items/import";
    }

    // ---------------------------------------------------------------- the checks

    public function test_a_clean_draft_has_no_issue(): void
    {
        $this->lib()
            ->assertJsonPath('form_b.issue_count', 0)
            ->assertJsonPath('form_b.lib_issues', [])
            ->assertJsonPath('lib.issue_count', 0)
            ->assertJsonPath('lib.can_submit', true);
    }

    public function test_a_duplicate_name_marks_both_rows(): void
    {
        $this->item(['line_item_name' => 'Supplies', 'expense_group' => null, 'rate' => 10, 'funder_amount' => 10]);
        // Another group, or another cost type: not a duplicate.
        $this->item(['line_item_name' => 'Supplies', 'expense_group' => 'Utilities', 'rate' => 10, 'funder_amount' => 10]);
        $this->item(['line_item_name' => 'supplies ', 'expense_group' => null, 'cost_type' => 'Indirect', 'rate' => 10, 'funder_amount' => 10]);

        $formB = $this->lib()->json('form_b');
        $issues = $this->issuesByName($formB);
        $this->assertSame(2, $formB['issue_count']);
        $this->assertSame(['duplicate_name'], $issues['Supplies#' . $this->lineItem->id]);
        $this->assertSame(2, count(array_filter($issues, fn ($codes) => $codes === ['duplicate_name'])));
    }

    public function test_no_amount_and_a_computation_outside_the_limits(): void
    {
        $none = $this->item(['line_item_name' => 'Water', 'rate' => 0]);
        $zero = $this->item(['line_item_name' => 'Internet', 'quantity' => 0, 'rate' => 100]);
        $periods = $this->item(['line_item_name' => 'Rent', 'rate' => 100, 'rate_period' => 'month', 'periods' => 121, 'funder_amount' => 12100]);
        $oneTime = $this->item(['line_item_name' => 'Fees', 'rate' => 100, 'periods' => 4, 'funder_amount' => 400]);
        $counterpartOnly = $this->item(['line_item_name' => 'Hall', 'rate' => 0, 'implementing_agency_amount' => 500]);

        $rows = collect($this->lib()->json('form_b.sections.0.cost_types.0.groups'))->flatMap(fn ($group) => $group['items'])->keyBy('id');
        $this->assertSame([[
            'code' => 'no_amount', 'field' => 'rate',
            'message' => 'No amount: enter a rate or an MSU counterpart funding amount.',
        ]], $rows[$none->id]['issues']);
        $this->assertSame(['computation', 'no_amount'], array_column($rows[$zero->id]['issues'], 'code'));
        $this->assertSame('Quantity: Enter a whole number from 1 to 9,999.', $rows[$zero->id]['issues'][0]['message']);
        $this->assertSame('Periods: Enter a whole number from 1 to 120.', $rows[$periods->id]['issues'][0]['message']);
        $this->assertSame('Periods: A one-time item is paid once. Choose Monthly or Quarterly for more periods.', $rows[$oneTime->id]['issues'][0]['message']);
        $this->assertSame([], $rows[$counterpartOnly->id]['issues']);
        $this->assertSame([], $rows[$this->lineItem->id]['issues']); // no computation (older data): not checked
    }

    public function test_the_lib_checks_against_the_grant_and_the_total_budget(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['funding_agency_amount' => 600000, 'total_approved_budget' => 450000]));
        $this->lib()
            ->assertJsonPath('form_b.issue_count', 0)
            ->assertJsonPath('form_b.lib_issues.0.code', 'budget_mismatch')
            ->assertJsonPath('form_b.lib_issues.0.message', 'The allocated total (₱500,000.00) must equal the total budget (₱450,000.00). It is ₱50,000.00 over.')
            ->assertJsonPath('form_b.lib_issues.1.code', 'grant_mismatch')
            ->assertJsonPath('form_b.lib_issues.1.message', 'The MOST-BARMM total (₱500,000.00) must equal the MOA grant amount (₱600,000.00). It is ₱100,000.00 short.');

        AuditLogger::muted(fn () => $this->project->update(['funding_agency_amount' => 0, 'total_approved_budget' => 500000]));
        $this->lib()->assertJsonPath('form_b.lib_issues.0.code', 'grant_missing')->assertJsonCount(1, 'form_b.lib_issues');
    }

    public function test_only_a_draft_or_returned_lib_shows_issues(): void
    {
        $this->item(['line_item_name' => 'Water', 'rate' => 0]);
        $this->lib()->assertJsonPath('form_b.issue_count', 1);
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_RETURNED]));
        $this->lib()->assertJsonPath('form_b.issue_count', 1);

        foreach ([Project::LIB_SUBMITTED, Project::LIB_APPROVED] as $status) {
            AuditLogger::muted(fn () => $this->project->update(['lib_status' => $status]));
            $response = $this->lib()->assertJsonPath('form_b.issue_count', 0)->assertJsonPath('form_b.lib_issues', [])->assertJsonPath('lib.issue_count', 0);
            $this->assertSame([], array_merge(...array_values($this->issuesByName($response->json('form_b')))), $status);
        }

        // The Program Leader viewing the draft sees the same issues.
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_DRAFT]));
        $this->actingAs($this->programLeader)->getJson("/api/program/projects/{$this->project->id}")
            ->assertOk()->assertJsonPath('form_b.issue_count', 1);
    }

    // ---------------------------------------------------------------- submit

    public function test_submit_is_refused_with_the_list_while_a_line_item_needs_fixing(): void
    {
        // The totals still match (the extra item has no amount).
        $this->item(['line_item_name' => 'Water', 'rate' => 0]);
        $this->lib()
            ->assertJsonPath('lib.can_submit', false)
            ->assertJsonPath('lib.issue_count', 1)
            ->assertJsonPath('lib.submit_blocker', '1 line item needs fixing. Fix the rows marked red, then submit.');

        $this->postJson("/api/projects/{$this->project->id}/lib/submit")
            ->assertStatus(422)
            ->assertJsonPath('errors.lib', [
                '1 line item needs fixing before you can submit the LIB for approval.',
                'Water: No amount: enter a rate or an MSU counterpart funding amount.',
            ]);
        $this->assertSame(Project::LIB_DRAFT, $this->project->fresh()->lib_status);

        // Fixed: submitted.
        AuditLogger::muted(fn () => LibCategory::where('line_item_name', 'Water')->delete());
        $this->postJson("/api/projects/{$this->project->id}/lib/submit")->assertOk();
        $this->assertSame(Project::LIB_SUBMITTED, $this->project->fresh()->lib_status);
    }

    // ---------------------------------------------------------------- import

    public function test_add_with_a_duplicate_name_imports_the_row_and_marks_it(): void
    {
        $file = fn () => $this->csv([
            'MOOE,,Other: Supplies,,Supplies,1,100,,,',   // same place and name as the fixture ("Supplies" group = the name)
            'MOOE,,Utilities,,Water,1,,,,',               // rate blank: not imported
            'MOOE,,Utilities,,Internet,0,100,,,',          // quantity 0: imported, red
        ]);
        $this->post($this->importUrl(), ['file' => $file()], ['Accept' => 'application/json'])->assertOk()
            ->assertJsonPath('counts.ready', 2)
            ->assertJsonPath('counts.fix', 2)
            ->assertJsonPath('counts.errors', 1)
            ->assertJsonPath('counts.duplicates_saved', 1)
            ->assertJsonPath('rows.0.status', 'fix')
            ->assertJsonPath('rows.1.status', 'error')
            ->assertJsonPath('rows.2.status', 'fix')
            ->assertJsonPath('mode', 'add');

        $this->post($this->importUrl(), ['file' => $file(), 'confirm' => '1'], ['Accept' => 'application/json'])
            ->assertCreated()->assertJsonPath('imported', 2)->assertJsonPath('need_fixing', 2);

        $issues = $this->issuesByName($this->lib()->assertJsonPath('form_b.issue_count', 3)->json('form_b'));
        $this->assertSame(['duplicate_name'], $issues['Supplies#' . $this->lineItem->id]);
        $this->assertSame(['computation', 'no_amount'], array_values(array_filter($issues, fn ($codes, $key) => str_starts_with($key, 'Internet#'), ARRAY_FILTER_USE_BOTH))[0]);
        $this->postJson("/api/projects/{$this->project->id}/lib/submit")->assertStatus(422);
    }

    public function test_replace_swaps_the_draft_in_one_go_and_its_names_are_not_duplicates(): void
    {
        $this->item(['line_item_name' => 'Water', 'rate' => 100, 'funder_amount' => 100]);
        $file = fn () => $this->csv([
            'MOOE,,Other: Supplies,,Supplies,1,"300,000.00",,,',
            'MOOE,,Utilities,,Water,1,"200,000.00",,,',
        ]);

        // Add: both rows repeat a draft name, so Replace is the natural choice.
        $this->post($this->importUrl(), ['file' => $file()], ['Accept' => 'application/json'])->assertOk()
            ->assertJsonPath('counts.duplicates_saved', 2)
            ->assertJsonPath('replace.allowed', true)
            ->assertJsonPath('replace.existing', 2);
        // Replace: the draft's names do not count; the totals start from zero.
        $this->post($this->importUrl(), ['file' => $file(), 'mode' => 'replace'], ['Accept' => 'application/json'])->assertOk()
            ->assertJsonPath('mode', 'replace')
            ->assertJsonPath('counts.fix', 0)
            ->assertJsonPath('totals.existing.count', 0)
            ->assertJsonPath('totals.after.allocated', 500000);

        $oldIds = LibCategory::where('project_id', $this->project->id)->pluck('id')->all();
        $audits = AuditTrail::count();
        $this->post($this->importUrl(), ['file' => $file(), 'mode' => 'replace', 'confirm' => '1'], ['Accept' => 'application/json'])
            ->assertCreated()->assertJsonPath('imported', 2)->assertJsonPath('replaced', 2)->assertJsonPath('mode', 'replace');

        $items = LibCategory::where('project_id', $this->project->id)->orderBy('line_item_name')->get();
        $this->assertSame(['Supplies', 'Water'], $items->pluck('line_item_name')->all());
        $this->assertSame([], array_intersect($oldIds, $items->pluck('id')->all()));
        $this->assertSame($audits + 1, AuditTrail::count());
        $entry = AuditTrail::latest('id')->first();
        $this->assertSame('Form B imported (replace): 2 rows from form-b.csv replaced 2 line items', $entry->reason);
        $this->assertSame('replace', $entry->new_values['mode']);
        $this->assertSame(['Supplies', 'Water'], array_column($entry->old_values['line_items'], 'line_item_name'));
        $this->lib()->assertJsonPath('form_b.issue_count', 0)->assertJsonPath('lib.can_submit', true);
    }

    public function test_replace_is_refused_once_a_line_item_is_in_use(): void
    {
        $this->expenseIn('draft');
        $file = fn () => $this->csv(['MOOE,,Utilities,,Water,1,100,,,']);

        $this->post($this->importUrl(), ['file' => $file(), 'mode' => 'replace'], ['Accept' => 'application/json'])->assertOk()
            ->assertJsonPath('mode', 'add')
            ->assertJsonPath('replace.allowed', false)
            ->assertJsonPath('replace.reason', 'Some line items already have expenses, payroll or purchase requests, so the draft cannot be replaced. Add to it instead.');
        $this->post($this->importUrl(), ['file' => $file(), 'mode' => 'replace', 'confirm' => '1'], ['Accept' => 'application/json'])
            ->assertStatus(422)->assertJsonValidationErrors(['mode']);
        $this->assertSame(['Supplies'], LibCategory::where('project_id', $this->project->id)->pluck('line_item_name')->all());

        // Add still works.
        $this->post($this->importUrl(), ['file' => $file(), 'confirm' => '1'], ['Accept' => 'application/json'])->assertCreated();
    }

    public function test_replace_is_refused_with_a_released_tranche_and_once_the_lib_is_approved(): void
    {
        $file = fn () => $this->csv(['MOOE,,Utilities,,Water,1,100,,,']);
        $this->releaseFunds();
        $this->post($this->importUrl(), ['file' => $file(), 'mode' => 'replace', 'confirm' => '1'], ['Accept' => 'application/json'])
            ->assertStatus(422)->assertJsonValidationErrors(['mode']);

        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_APPROVED]));
        $this->post($this->importUrl(), ['file' => $file(), 'mode' => 'replace', 'confirm' => '1'], ['Accept' => 'application/json'])
            ->assertStatus(422)->assertJsonValidationErrors(['lib']);
        $this->assertSame(['Supplies'], LibCategory::where('project_id', $this->project->id)->pluck('line_item_name')->all());
    }

    public function test_an_unknown_mode_is_refused(): void
    {
        $this->post($this->importUrl(), ['file' => $this->csv(['MOOE,,Utilities,,Water,1,100,,,']), 'mode' => 'merge'], ['Accept' => 'application/json'])
            ->assertStatus(422)->assertJsonValidationErrors(['mode']);
    }
}

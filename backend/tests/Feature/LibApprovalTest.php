<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\LibCategory;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Services\AuditLogger;
use App\Services\LibApprovalService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * LIB (Form B) approval: the Project Leader prepares the line items and
 * submits them; the Program Leader approves (locks) or returns them
 * (LibApprovalService). Fixture: WF-001, "Supplies" MOOE 500,000 (funder).
 * Here its LIB starts as a draft with a grant and a total budget of 500,000,
 * so the funder total equals the grant and the allocated total the budget.
 */
class LibApprovalTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_DRAFT, 'funding_agency_amount' => 500000, 'total_approved_budget' => 500000]));
    }

    private function lineItemUrl(): string
    {
        return "/api/projects/{$this->project->id}/line-items";
    }

    private function submit(array $body = []): \Illuminate\Testing\TestResponse
    {
        return $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/lib/submit", $body);
    }

    private function libApproval(): ApprovalRequest
    {
        return ApprovalRequest::where('project_id', $this->project->id)->where('type', LibApprovalService::TYPE)->latest('id')->firstOrFail();
    }

    private function decide(string $decision, ?string $remarks = null): \Illuminate\Testing\TestResponse
    {
        return $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$this->libApproval()->id}/decision", ['decision' => $decision, 'remarks' => $remarks]);
    }

    public function test_the_program_leader_cannot_edit_line_items(): void
    {
        $item = $this->lineItem;
        $audit = AuditTrail::count();
        $this->actingAs($this->programLeader);
        $this->postJson($this->lineItemUrl(), ['category_type' => 'PS', 'expense_group' => 'Honoraria', 'line_item_name' => 'Honoraria', 'quantity' => 1, 'rate' => 1])
            ->assertForbidden()->assertJsonPath('message', 'The Project Leader prepares the Line-Item Budget; the Program Leader approves it.');
        $this->patchJson("/api/line-items/{$item->id}", ['line_item_name' => 'X'])->assertForbidden();
        $this->deleteJson("/api/line-items/{$item->id}")->assertForbidden();
        // The old Program Leader routes are gone.
        $this->postJson("/api/program/projects/{$this->project->id}/line-items", ['category_type' => 'PS', 'expense_group' => 'Honoraria', 'line_item_name' => 'X', 'quantity' => 1, 'rate' => 1])->assertNotFound();
        $this->patchJson("/api/program/line-items/{$item->id}", ['line_item_name' => 'X'])->assertNotFound();

        // Other roles on the project, and people outside it, cannot either.
        foreach ([$this->assistant, $this->finance, $this->researcher, $this->outsider] as $user) {
            $this->actingAs($user)->postJson($this->lineItemUrl(), ['category_type' => 'PS', 'expense_group' => 'Honoraria', 'line_item_name' => 'X', 'quantity' => 1, 'rate' => 1])->assertForbidden();
            $this->actingAs($user)->postJson("/api/projects/{$this->project->id}/lib/submit")->assertForbidden();
        }
        $this->assertSame($audit, AuditTrail::count());
        $this->assertSame('Supplies', $item->fresh()->line_item_name);
    }

    public function test_the_project_leader_edits_line_items_only_while_draft_or_returned(): void
    {
        $this->project->update(['total_approved_budget' => 1000000]); // room for another line item
        $this->actingAs($this->projectLeader);
        $id = $this->postJson($this->lineItemUrl(), ['category_type' => 'PS', 'expense_group' => 'Honoraria', 'line_item_name' => 'Project Leader', 'quantity' => 1, 'rate' => 8800, 'rate_period' => 'month', 'periods' => 12])
            ->assertCreated()->assertJsonPath('line_item.funder_amount', 105600)->json('line_item.id');
        $this->patchJson("/api/line-items/{$id}", ['implementing_agency_amount' => 5000])->assertOk()->assertJsonPath('line_item.allocated', 110600);
        $this->deleteJson("/api/line-items/{$id}")->assertOk();

        foreach ([Project::LIB_SUBMITTED, Project::LIB_APPROVED] as $status) {
            $this->project->update(['lib_status' => $status]);
            $this->postJson($this->lineItemUrl(), ['category_type' => 'PS', 'expense_group' => 'Honoraria', 'line_item_name' => 'Honoraria', 'quantity' => 1, 'rate' => 1])
                ->assertStatus(422)->assertJsonValidationErrors(['lib']);
            $this->patchJson("/api/line-items/{$this->lineItem->id}", ['line_item_name' => 'X'])->assertStatus(422)->assertJsonValidationErrors(['lib']);
            $this->deleteJson("/api/line-items/{$this->lineItem->id}")->assertStatus(422)->assertJsonValidationErrors(['lib']);
        }
        $this->assertSame('The LIB is approved and locked. Change allocations through a realignment request.',
            $this->patchJson("/api/line-items/{$this->lineItem->id}", ['line_item_name' => 'X'])->json('errors.lib.0'));

        $this->project->update(['lib_status' => Project::LIB_RETURNED]);
        $this->patchJson("/api/line-items/{$this->lineItem->id}", ['line_item_name' => 'Laboratory supplies'])->assertOk();
    }

    public function test_submit_requires_line_items_and_the_funder_total_equal_to_the_grant(): void
    {
        // Funder total 500,000 vs a grant of 600,000.
        $this->project->update(['funding_agency_amount' => 600000]);
        $this->submit()->assertStatus(422)->assertJsonPath('errors.lib.0',
            'The MOST-BARMM total (₱500,000.00) must equal the MOA grant amount (₱600,000.00). It is ₱100,000.00 short.');
        $this->project->update(['funding_agency_amount' => 400000.50]);
        $this->submit()->assertStatus(422)->assertJsonPath('errors.lib.0',
            'The MOST-BARMM total (₱500,000.00) must equal the MOA grant amount (₱400,000.50). It is ₱99,999.50 over.');
        $this->project->update(['funding_agency_amount' => 0]);
        $this->submit()->assertStatus(422)->assertJsonValidationErrors(['lib']);

        // No line items.
        $empty = $this->project->replicate(['code'])->fill(['code' => 'WF-009', 'funding_agency_amount' => 1000]);
        $empty->save();
        $this->assignTo($this->projectLeader, $empty, 'project-leader');
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$empty->id}/lib/submit")->assertStatus(422)
            ->assertJsonPath('errors.lib.0', 'Add at least one line item before submitting the LIB.');

        $this->assertSame(0, ApprovalRequest::where('type', LibApprovalService::TYPE)->count());
        $this->assertSame(Project::LIB_DRAFT, $this->project->fresh()->lib_status);
        $this->getJson("/api/projects/{$this->project->id}/lib")->assertOk()
            ->assertJsonPath('lib.can_submit', false)->assertJsonPath('lib.can_edit', true);
    }

    public function test_submit_requires_the_allocated_total_equal_to_the_total_budget(): void
    {
        // Funder 500,000 matches the grant, but the budget is 600,000: 100,000 short.
        $this->project->update(['total_approved_budget' => 600000]);
        $this->submit()->assertStatus(422)->assertJsonPath('errors.lib.0',
            'The allocated total (₱500,000.00) must equal the total budget (₱600,000.00). It is ₱100,000.00 short.');
        $this->getJson("/api/projects/{$this->project->id}/lib")->assertOk()
            ->assertJsonPath('lib.can_submit', false)
            ->assertJsonPath('lib.budget_difference', -100000)
            ->assertJsonPath('lib.submit_blocker', 'The allocated total (₱500,000.00) must equal the total budget (₱600,000.00). It is ₱100,000.00 short.');

        // The counterpart counts too: 500,000 funder + 150,000 counterpart is 50,000 over.
        $withCounterpart = ['implementing_agency_amount' => 150000, 'quantity' => 1, 'rate' => 500000];
        $this->patchJson("/api/line-items/{$this->lineItem->id}", $withCounterpart)->assertStatus(422)->assertJsonValidationErrors(['funder_amount']); // over the 600,000 budget
        $this->project->update(['total_approved_budget' => 700000]);
        $this->patchJson("/api/line-items/{$this->lineItem->id}", $withCounterpart)->assertOk();
        $this->project->update(['total_approved_budget' => 600000]);
        $this->submit()->assertStatus(422)->assertJsonPath('errors.lib.0',
            'The allocated total (₱650,000.00) must equal the total budget (₱600,000.00). It is ₱50,000.00 over.');

        // Funder 500,000 = grant and 650,000 = budget: submitted.
        $this->project->update(['total_approved_budget' => 650000]);
        $this->submit()->assertOk()->assertJsonPath('lib.status', 'submitted');
    }

    public function test_the_grant_and_total_budget_lock_once_the_lib_is_submitted_or_approved(): void
    {
        $url = "/api/program/projects/{$this->project->id}";
        $this->actingAs($this->programLeader);
        // Draft: editable.
        $this->patchJson($url, ['total_approved_budget' => 600000, 'funding_agency_amount' => 550000])->assertOk();
        $this->patchJson($url, ['total_approved_budget' => 500000, 'funding_agency_amount' => 500000])->assertOk();

        $this->submit()->assertOk();
        $this->actingAs($this->programLeader);
        $audit = AuditTrail::count();
        $this->patchJson($url, ['total_approved_budget' => 600000, 'funding_agency_amount' => 600000])->assertStatus(422)
            ->assertJsonPath('errors.total_approved_budget.0', 'The LIB is waiting for approval, so the total budget cannot change. Return the LIB first.')
            ->assertJsonPath('errors.funding_agency_amount.0', 'The LIB is waiting for approval, so the grant amount cannot change. Return the LIB first.');
        $this->assertSame(['500000.00', '500000.00'], [(string) $this->project->fresh()->total_approved_budget, (string) $this->project->fresh()->funding_agency_amount]);
        $this->assertSame($audit, AuditTrail::count());
        // Sending the same values again (the edit form does) and other fields still save.
        $this->patchJson($url, [
            'total_approved_budget' => '500,000.00', 'funding_agency_amount' => 500000,
            'moa_number' => 'MOA-2026-77', 'moa_date' => '2026-01-15', 'fund_source' => 'GAAB 2026', 'end_date' => '2027-01-31',
        ])->assertOk();
        $this->assertSame('MOA-2026-77', $this->project->fresh()->moa_number);
        $this->getJson($url)->assertOk()->assertJsonPath('setup.lib.money_locked', true);

        $this->decide('approved')->assertOk();
        $this->patchJson($url, ['funding_agency_amount' => 400000])->assertStatus(422)
            ->assertJsonPath('errors.funding_agency_amount.0', 'The LIB is approved, so the grant amount cannot change.');

        // Returned: editable again.
        $this->project->update(['lib_status' => Project::LIB_RETURNED]);
        $this->patchJson($url, ['total_approved_budget' => 550000])->assertOk();
        $this->getJson($url)->assertOk()->assertJsonPath('setup.lib.money_locked', false);
    }

    public function test_submit_refuses_an_uploaded_file_the_line_items_are_the_form_b(): void
    {
        Storage::fake('local');
        $audit = AuditTrail::count();
        $this->actingAs($this->projectLeader)->post("/api/projects/{$this->project->id}/lib/submit", [
            'note' => 'Final LIB per the MOA.',
            'file' => UploadedFile::fake()->create('form-b-signed.pdf', 50, 'application/pdf'),
        ], ['Accept' => 'application/json'])
            ->assertStatus(422)
            ->assertJsonPath('errors.file.0', 'The LIB no longer takes an uploaded file: the line items you entered are the Form B. Submit without a file.');

        // Nothing was submitted or stored.
        $this->assertSame(0, ApprovalRequest::where('type', LibApprovalService::TYPE)->count());
        $this->assertSame(Project::LIB_DRAFT, $this->project->fresh()->lib_status);
        $this->assertSame([], Storage::disk('local')->allFiles());
        $this->assertSame($audit, AuditTrail::count());
    }

    public function test_an_old_lib_request_keeps_its_signed_form_b_attachment(): void
    {
        Storage::fake('local');
        $this->submit()->assertOk();
        $approval = $this->libApproval();
        // A request sent before the upload was removed: its stored file stays and still shows.
        \App\Http\Controllers\DocumentController::attach($approval, UploadedFile::fake()->create('form-b-signed.pdf', 50, 'application/pdf'), 'other', $this->projectLeader, 'Signed Form B');

        $documents = $this->actingAs($this->programLeader)->getJson("/api/approvals/{$approval->id}")->assertOk()->json('approval.documents');
        $this->assertCount(1, $documents);
        $this->assertSame('form-b-signed.pdf', $documents[0]['file_name']);
        $this->assertNotEmpty($documents[0]['download_url']);
    }

    public function test_submit_creates_one_pending_lib_approval(): void
    {
        $audit = AuditTrail::count();
        $this->submit(['note' => 'Final LIB per the MOA.'])
            ->assertOk()->assertJsonPath('lib.status', 'submitted')->assertJsonPath('lib.can_edit', false);

        $approval = $this->libApproval();
        $this->assertSame(['pending', (int) $this->projectLeader->id, 'Final LIB per the MOA.'], [$approval->status, (int) $approval->requested_by, $approval->justification]);
        $this->assertSame('500000.00', (string) $approval->amount);
        $this->assertSame(0, $approval->documents()->count());
        $this->assertTrue(AuditTrail::where('id', '>', $audit)->where('action', 'requested')->where('model_type', 'ApprovalRequest')->exists());
        $this->assertSame(1, $this->programLeader->notifications()->where('data->kind', 'lib_approval')->where('data->event', 'requested')->count());

        // On the Approvals page: the LIB approval type, its Form B and totals against the grant.
        $this->actingAs($this->programLeader);
        $list = $this->getJson('/api/program/approvals?type=lib')->assertOk();
        $this->assertContains(['value' => 'lib', 'label' => 'LIB approval'], $list->json('types'));
        $this->assertSame([$approval->id], array_column($list->json('approvals'), 'id'));
        $detail = $this->getJson("/api/approvals/{$approval->id}")->assertOk()
            ->assertJsonPath('approval.type_label', 'LIB approval')
            ->assertJsonPath('approval.details.kind', 'lib')
            ->assertJsonPath('approval.details.totals.funder', 500000)
            ->assertJsonPath('approval.details.grant', 500000)
            ->assertJsonPath('approval.details.difference', 0)
            ->assertJsonPath('approval.can_decide', true);
        $this->assertNotEmpty($detail->json('approval.details.form_b.sections'));
        $this->assertCount(0, $detail->json('approval.documents'));

        // Submitted is not editable, and not submittable again.
        $this->submit()->assertStatus(422)->assertJsonValidationErrors(['lib']);
    }

    public function test_approve_locks_the_lib_and_maker_is_never_checker(): void
    {
        $this->submit()->assertOk();
        // The Project Leader cannot approve their own LIB.
        $this->actingAs($this->projectLeader)->postJson("/api/program/approvals/{$this->libApproval()->id}/decision", ['decision' => 'approved'])->assertForbidden();

        $audit = AuditTrail::count();
        $this->decide('approved')->assertOk();
        $project = $this->project->fresh();
        $this->assertSame(Project::LIB_APPROVED, $project->lib_status);
        $this->assertNotNull($project->lib_decided_at);
        $this->assertTrue(AuditTrail::where('id', '>', $audit)->where('action', 'approved')->where('model_id', $this->libApproval()->id)->exists());
        $this->assertSame(1, $this->projectLeader->notifications()->where('data->kind', 'lib_approval')->where('data->event', 'approved')->count());

        // Locked: line items change only through a realignment request.
        $this->actingAs($this->projectLeader)->patchJson("/api/line-items/{$this->lineItem->id}", ['rate' => 1])->assertStatus(422)->assertJsonValidationErrors(['lib']);
        $this->decide('approved')->assertStatus(409);
    }

    public function test_return_requires_a_reason_and_the_project_leader_resubmits(): void
    {
        $this->submit()->assertOk();
        $this->decide('returned', '  ')->assertStatus(422)->assertJsonValidationErrors(['remarks']);
        $this->assertSame(Project::LIB_SUBMITTED, $this->project->fresh()->lib_status);

        $this->decide('returned', 'Split Supplies into reagents and glassware.')->assertOk();
        $this->assertSame(Project::LIB_RETURNED, $this->project->fresh()->lib_status);
        $this->assertSame(1, $this->projectLeader->notifications()->where('data->kind', 'lib_approval')->where('data->event', 'returned')->count());
        $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/lib")->assertOk()
            ->assertJsonPath('lib.status', 'returned')
            ->assertJsonPath('lib.return_reason', 'Split Supplies into reagents and glassware.')
            ->assertJsonPath('lib.can_edit', true);

        // Editable again, then resubmitted on the same request.
        $this->patchJson("/api/line-items/{$this->lineItem->id}", ['line_item_name' => 'Laboratory reagents', 'quantity' => 1, 'rate' => 300000])->assertOk();
        $this->postJson($this->lineItemUrl(), ['category_type' => 'MOOE', 'expense_group' => 'Supplies and Materials Expenses', 'line_item_name' => 'Glassware', 'quantity' => 1, 'rate' => 200000])->assertCreated();
        $id = $this->libApproval()->id;
        $this->submit()->assertOk();
        $approval = $this->libApproval();
        $this->assertSame([$id, 'pending', 'Split Supplies into reagents and glassware.'], [$approval->id, $approval->status, $approval->last_return_reason]);
        $this->assertSame(1, ApprovalRequest::where('type', LibApprovalService::TYPE)->count());
        $this->assertTrue(AuditTrail::where('action', 'resubmitted')->where('model_id', $id)->exists());

        $this->decide('approved')->assertOk();
        $this->assertTrue($this->project->fresh()->libApproved());
    }

    public function test_recording_is_blocked_until_the_lib_is_approved(): void
    {
        $ps = AuditLogger::muted(fn () => LibCategory::create(['project_id' => $this->project->id, 'category_type' => 'PS', 'line_item_name' => 'Honoraria', 'allocated_amount' => 0]));
        $tranche = AuditLogger::muted(fn () => ProjectTranche::create(['project_id' => $this->project->id, 'sequence' => 1, 'name' => '', 'amount' => 250000, 'planned_release_date' => '2026-03-01', 'status' => 'upcoming']));
        $calls = [
            [$this->assistant, "/api/projects/{$this->project->id}/purchase-requests", [
                'purpose' => 'Glassware', 'funding_source' => 'funder',
                'items' => [['lib_category_id' => $this->lineItem->id, 'quantity' => 2, 'unit' => 'set', 'description' => 'Beakers', 'unit_cost' => 1750]],
            ]],
            [$this->assistant, "/api/projects/{$this->project->id}/payroll", ['month' => '2026-03', 'lib_category_id' => $ps->id]],
            [$this->projectLeader, "/api/projects/{$this->project->id}/budget-requests", ['type' => 'fund_release', 'project_tranche_id' => $tranche->id, 'justification' => 'Start of work.']],
        ];

        foreach ([Project::LIB_DRAFT, Project::LIB_SUBMITTED, Project::LIB_RETURNED] as $status) {
            $this->project->update(['lib_status' => $status]);
            foreach ($calls as [$user, $url, $body]) {
                $text = $this->actingAs($user)->postJson($url, $body)->assertStatus(422)
                    ->assertJsonValidationErrors(['lib'])->json('errors.lib.0');
                $this->assertStringStartsWith(LibApprovalService::NOT_APPROVED, $text, $url);
            }
        }
        $this->assertSame(0, $this->project->expenses()->count());
        $this->assertSame(0, $this->project->purchaseRequests()->count());
        $this->assertSame(0, ApprovalRequest::where('type', 'disbursement')->count());

        // The Program Leader still plans releases and sets up personnel.
        $this->actingAs($this->programLeader)->postJson("/api/program/projects/{$this->project->id}/tranches", ['amount' => 100000, 'planned_release_date' => '2026-06-01'])->assertCreated();
        $this->postJson("/api/program/projects/{$this->project->id}/personnel", [
            'user_id' => $this->assistant->id, 'position' => 'Project Staff', 'lib_category_id' => $ps->id,
            'special_order_no' => 'SO 1', 'effective_from' => '2026-01-01', 'effective_to' => '2026-12-31', 'monthly_honorarium' => 8800,
        ])->assertCreated();

        // Approved (and funds released): recording works.
        $this->project->update(['lib_status' => Project::LIB_APPROVED]);
        $this->releaseFunds(null, 100000);
        $this->actingAs($this->assistant)->postJson("/api/projects/{$this->project->id}/purchase-requests", [
            'purpose' => 'Glassware', 'funding_source' => 'funder',
            'items' => [['lib_category_id' => $this->lineItem->id, 'quantity' => 2, 'unit' => 'set', 'description' => 'Beakers', 'unit_cost' => 1750]],
        ])->assertCreated();
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/budget-requests", ['type' => 'fund_release', 'project_tranche_id' => $tranche->id, 'justification' => 'Start of work.'])->assertCreated();
    }

    public function test_a_new_project_starts_as_a_draft_and_its_leader_is_told_to_prepare_the_lib(): void
    {
        $leader = $this->freeLeader();
        $id = $this->actingAs($this->programLeader)->postJson('/api/program/projects', [
            'title' => 'Seaweed Value Chain', 'code' => 'RP-2026-040', 'funding_agency_id' => $this->project->funding_agency_id,
            'start_date' => '2026-01-01', 'end_date' => '2026-12-31', 'total_approved_budget' => 1000000, 'project_leader_id' => $leader->id,
            'funding_agency_amount' => 800000,
        ])->assertCreated()->json('project.id');

        $this->assertSame(Project::LIB_DRAFT, Project::findOrFail($id)->lib_status);
        $note = $leader->notifications()->where('data->kind', 'lib_approval')->first();
        $this->assertSame(['prepare', 'Prepare the LIB', '/budget?project=' . $id], [$note->data['event'], $note->data['title'], $note->data['link']]);

        // The project list carries the status for the banner.
        $row = collect($this->actingAs($leader)->getJson('/api/projects')->json())->firstWhere('id', $id);
        $this->assertSame('draft', $row['lib_status']);
        $this->getJson("/api/projects/{$id}/lib")->assertOk()->assertJsonPath('lib.can_edit', true)->assertJsonPath('lib.grant', 800000);
        // The Program Leader sees it read-only.
        $this->actingAs($this->programLeader)->getJson("/api/program/projects/{$id}")->assertOk()
            ->assertJsonPath('setup.lib.status', 'draft')->assertJsonPath('setup.lib.can_edit', false);
    }

    /**
     * A project the Program Leader just created, with no line items: every
     * payload the Project Leader's pages read says Draft, and the LIB
     * endpoint offers the editor (the page shows it, not an empty table).
     */
    public function test_a_draft_project_with_zero_line_items_reaches_the_project_leader_as_draft(): void
    {
        $leader = $this->freeLeader();
        $id = $this->actingAs($this->programLeader)->postJson('/api/program/projects', [
            'title' => 'Seaweed Biorefinery', 'code' => 'RP-2026-101', 'funding_agency_id' => $this->project->funding_agency_id,
            'start_date' => '2026-01-01', 'end_date' => '2026-12-31', 'total_approved_budget' => 1000000, 'project_leader_id' => $leader->id,
            'funding_agency_amount' => 1000000,
        ])->assertCreated()->json('project.id');
        $this->assertSame(0, LibCategory::where('project_id', $id)->count());
        $this->assertSame('draft', DB::table('projects')->where('id', $id)->value('lib_status'));

        $this->actingAs($leader);
        $this->assertSame('draft', collect($this->getJson('/api/projects')->assertOk()->json())->firstWhere('id', $id)['lib_status']);
        $this->getJson("/api/projects/{$id}")->assertOk()->assertJsonPath('project.lib_status', 'draft');
        $this->getJson("/api/projects/{$id}/leader-overview")->assertOk()->assertJsonPath('project.lib_status', 'draft');
        $this->getJson("/api/projects/{$id}/lib")->assertOk()
            ->assertJsonPath('lib.status', 'draft')
            ->assertJsonPath('lib.line_items', 0)
            ->assertJsonPath('lib.can_edit', true)
            ->assertJsonPath('lib.can_submit', false)
            ->assertJsonPath('lib.submit_blocker', 'Add at least one line item before submitting the LIB.')
            ->assertJsonPath('form_b.sections', []);
        // The editor's first line item goes through.
        $this->postJson("/api/projects/{$id}/line-items", ['category_type' => 'MOOE', 'expense_group' => 'Supplies and Materials Expenses', 'line_item_name' => 'Reagents', 'quantity' => 1, 'rate' => 1000])->assertCreated();

        $this->actingAs($this->programLeader)->getJson("/api/program/projects/{$id}")->assertOk()
            ->assertJsonPath('project.lib_status', 'draft')->assertJsonPath('setup.lib.can_edit', false);
    }

    public function test_the_migration_marks_projects_with_line_items_approved(): void
    {
        $migration = include database_path('migrations/2026_12_06_000001_add_lib_status_to_projects.php');

        // A row inserted without the column gets the default (Approved).
        $legacy = DB::table('projects')->insertGetId([
            'code' => 'OLD-1', 'title' => 'Older project', 'funding_agency_id' => $this->project->funding_agency_id,
            'total_approved_budget' => 1000, 'start_date' => '2025-01-01', 'end_date' => '2025-12-31',
            'created_at' => now(), 'updated_at' => now(),
        ]);
        $this->assertSame('approved', DB::table('projects')->where('id', $legacy)->value('lib_status'));

        // As right after the column was added: every row has the default.
        DB::table('projects')->update(['lib_status' => 'approved']);
        $migration->markExisting();

        $this->assertSame('approved', $this->project->fresh()->lib_status);      // has line items
        $this->assertSame('draft', $this->otherProject->fresh()->lib_status);    // none
        $this->assertSame('draft', DB::table('projects')->where('id', $legacy)->value('lib_status'));
    }
}

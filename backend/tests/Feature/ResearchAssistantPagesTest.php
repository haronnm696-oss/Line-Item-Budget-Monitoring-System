<?php

namespace Tests\Feature;

use App\Support\Percent;
use App\Http\Controllers\DocumentController;
use App\Models\AuditTrail;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\ProjectUser;
use App\Models\PurchaseRequest;
use App\Models\User;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Research Assistant pages: Overview KPIs, Tracking (records in routing and
 * older expenses waiting for their check), the sidebar badge, "Enter check"
 * and late receipts. Every step goes through the endpoints the UI calls.
 */
class ResearchAssistantPagesTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
        ]));
    }

    private function url(string $path = ''): string
    {
        return "/api/projects/{$this->project->id}/{$path}";
    }

    public function test_tracking_holds_records_in_routing_and_older_expenses_waiting_for_their_check(): void
    {
        $this->expenseIn('submitted');
        $this->expenseIn('endorsed', null, true, ['description' => 'Printing of survey forms']);
        $this->purchaseRequestRouted();
        $this->routedBatch();
        $this->purchaseRequestDraft(); // a draft is not waiting
        $this->expenseIn('archived');  // archived: not waiting

        $ra = $this->actingAs($this->assistant)->getJson($this->url('assistant-overview'))->assertOk();
        $pl = $this->actingAs($this->projectLeader)->getJson($this->url('leader-overview'))->assertOk();

        $this->assertSame(4, $ra->json('kpis.waiting'));
        // The Project Leader sees what is in routing (not the older expenses).
        $this->assertSame(2, $pl->json('kpis.in_routing'));
        $this->assertSame(1, $ra->json('kpis.drafts'));
        $this->assertSame(0, $ra->json('kpis.returned'));

        $tab = $this->actingAs($this->assistant)->getJson($this->url('my-submissions?tab=waiting'))->assertOk();
        $this->assertCount(4, $tab->json('items'));
        $this->assertSame(4, $tab->json('counts.waiting'));
        $items = collect($tab->json('items'));
        $expense = $items->firstWhere('type', 'expense');
        $this->assertSame('Recorded before document routing. Enter the check number and date issued when the Cashier issues it.', $expense['next_step']);
        $this->assertTrue($expense['can_enter_check']);
        $yesterday = now()->subDay()->toDateString();
        $request = $items->firstWhere('type', 'purchase_request');
        // The banner date reads "Dec 16, 2026", not "2026-12-16"; the routing data keeps Y-m-d.
        $since = now()->subDay()->format('M j, Y');
        $this->assertSame("At Office of the President since {$since}. Record when OVCRED receives it.", $request['next_step']);
        $this->assertSame([$yesterday, 'OP'], [$request['routing']['current_received_at'], $request['routing']['current_office']]);
    }

    public function test_the_routing_actions_follow_the_office_and_the_maker(): void
    {
        $batch = $this->routedBatch();
        $item = fn (?\App\Models\User $as = null) => $this->actingAs($as ?? $this->assistant)
            ->getJson($this->url("my-submissions/payroll/{$batch->id}"))->assertOk()->json('item');

        // At OVCRED: the next office can be recorded, no check yet, nothing to undo (first step).
        $at = $item();
        $this->assertSame(['routing', 'OVCRED', 'BUDGET'], [$at['routing']['workflow_status'], $at['routing']['current_office'], $at['routing']['next_office']]);
        $this->assertSame([true, false, true, false, true, false], [$at['can_route'], $at['can_issue_check'], $at['can_back_to_draft'], $at['can_undo_step'], $at['can_cancel'], $at['can_submit']]);

        // Another Research Assistant sees it but only the maker routes or cancels.
        $other = $this->member('research-assistant');
        $theirs = $item($other);
        $this->assertSame([false, false], [$theirs['can_route'], $theirs['can_cancel']]);

        // At the Cashier: only the check is left.
        foreach (['BUDGET', 'ACCOUNTING', 'CASHIER'] as $office) {
            $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/routing-steps", ['office' => $office, 'received_at' => now()->toDateString()])->assertOk();
        }
        $cashier = $item();
        $this->assertSame([false, true, true], [$cashier['can_route'], $cashier['can_issue_check'], $cashier['can_undo_step']]);
        $this->assertStringContainsString('Enter the check number and date issued', $cashier['next_step']);

        // Paid: nothing left to do; the check is shown.
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-31', 'date_issued' => now()->toDateString()])->assertOk();
        $paid = $item();
        $this->assertSame(['paid', 'CHK-31'], [$paid['routing']['workflow_status'], $paid['routing']['check_no']]);
        $this->assertSame([false, false, false, false], [$paid['can_route'], $paid['can_issue_check'], $paid['can_back_to_draft'], $paid['can_cancel']]);
        $this->assertSame('completed', $paid['tab']);
    }

    public function test_the_sidebar_badge_equals_the_tracking_count(): void
    {
        $this->expenseIn('submitted');
        $this->purchaseRequestRouted();
        $this->purchaseRequestDraft(); // not tracked
        // Another Research Assistant's record counts too: every one of them sees the whole project.
        $other = $this->member('research-assistant');
        $this->expenseIn('submitted', $other);

        $overview = $this->actingAs($this->assistant)->getJson($this->url('assistant-overview'))->assertOk();
        $badges = $this->getJson($this->url('assistant-badges'))->assertOk();
        $tracking = $this->getJson($this->url('my-submissions?tab=waiting'))->assertOk();

        $this->assertSame(3, $badges->json('tracking'));
        $this->assertSame($overview->json('kpis.waiting'), $badges->json('tracking'));
        $this->assertSame($badges->json('tracking'), $tracking->json('counts.waiting'));
        $this->assertArrayNotHasKey('my_submissions', $badges->json());

        // Only a Research Assistant of the project opens these pages.
        foreach ([$this->projectLeader, $this->finance, $this->outsider] as $user) {
            $this->actingAs($user)->getJson($this->url('assistant-badges'))->assertForbidden();
        }
    }

    public function test_an_older_expense_is_read_only_and_archived_ones_are_listed_as_not_counted(): void
    {
        $archived = $this->expenseIn('archived', null, true, ['return_reason' => 'Receipt is unclear.']);
        $waiting = $this->expenseIn('endorsed');

        $item = $this->actingAs($this->assistant)->getJson($this->url("my-submissions/expense/{$archived->id}"))->assertOk();
        $item->assertJsonPath('item.workflow_status', 'archived')
            ->assertJsonPath('item.workflow_label', 'Archived')
            ->assertJsonPath('item.can_edit', false)
            ->assertJsonPath('item.can_enter_check', false)
            ->assertJsonPath('item.edit', null);
        $this->assertSame('completed', $item->json('item.tab'));

        $this->getJson($this->url("my-submissions/expense/{$waiting->id}"))->assertOk()
            ->assertJsonPath('item.workflow_label', 'Waiting for the check')
            ->assertJsonPath('item.can_enter_check', true)
            ->assertJsonPath('item.can_submit', false);
        // Not for the Project Leader: only a Research Assistant enters the check.
        $this->actingAs($this->projectLeader)->getJson($this->url('expenses'))->assertOk()->assertJsonMissing(['can_resubmit' => true]);
    }

    public function test_sent_back_drafts_show_their_remarks_to_the_maker_only(): void
    {
        $requestId = $this->purchaseRequestRouted();
        $batch = $this->routedBatch();
        // An office sends the PR and the payroll back: drafts again, with the remarks.
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$requestId}/back-to-draft", ['remarks' => 'Attach a second quotation.'])->assertOk();
        $this->postJson("/api/payroll-batches/{$batch->id}/back-to-draft", ['remarks' => 'Wrong months.'])->assertOk();

        $drafts = collect($this->getJson($this->url('my-submissions?tab=drafts'))->assertOk()->json('items'))->keyBy('type');
        $this->assertSame('Attach a second quotation.', $drafts['purchase_request']['return_reason']);
        $this->assertSame('Wrong months.', $drafts['payroll']['return_reason']);
        $this->assertTrue($drafts['purchase_request']['can_edit']);

        // Another Research Assistant of the project: the record is not editable.
        $other = $this->member('research-assistant');
        $this->actingAs($other)->getJson($this->url("my-submissions/purchase_request/{$requestId}"))->assertOk()
            ->assertJsonPath('item.can_edit', false)
            ->assertJsonPath('item.edit', null);
    }

    public function test_no_payroll_rates_label_or_deduction_settings_are_sent(): void
    {
        $this->routedBatch();
        $urls = [
            [$this->assistant, $this->url('payroll?month=2026-11'), ['rates_label', 'unset_rules', 'deductionBreakdown']],
            [$this->finance, $this->url('payroll-batches'), ['rates_label']],
            [$this->finance, $this->url(), ['payroll_rates_label']], // Reports: Payroll register
            [$this->finance, $this->url('payroll-register'), ['rates_label', 'deduction_types']],
        ];

        foreach ($urls as [$user, $url, $keys]) {
            $json = $this->actingAs($user)->getJson($url)->assertOk()->json();
            foreach ($keys as $key) {
                $this->assertArrayNotHasKey($key, $json, $url);
            }
        }
    }

    public function test_dashboards_keep_a_tiny_spent_share_above_zero(): void
    {
        // ₱300 verified of the project budget: rounds to 0.0%, must not read as nothing.
        $this->expenseIn('verified', null, true, ['amount' => 300]);

        $kpis = $this->actingAs($this->assistant)->getJson($this->url())->assertOk()->json('kpis');
        $this->assertGreaterThan(0, $kpis['utilization_pct']);
        $this->assertLessThan(0.05, $kpis['utilization_pct']);

        // The CSV keeps the plain number (spreadsheets sum and sort it), never "<0.1".
        $csv = $this->actingAs($this->projectLeader)->get($this->url('reports/utilization'))->assertOk()->getContent();
        $total = collect(preg_split('/
/', ltrim($csv, "ï»¿")))->first(fn ($line) => str_starts_with($line, 'GRAND TOTAL'));
        $cell = str_getcsv($total)[5];
        $this->assertIsNumeric($cell);
        $this->assertEqualsWithDelta($kpis['utilization_pct'], (float) $cell, 1e-6);
        $this->assertStringNotContainsString('<', $csv);
    }

    public function test_entering_the_check_moves_an_older_linked_expense_from_pending_to_spent(): void
    {
        $prId = $this->purchaseRequestDraft(['estimated_amount' => 24000]);
        AuditLogger::muted(fn () => PurchaseRequest::whereKey($prId)->update(['workflow_status' => 'fulfilled']));
        $expense = $this->expenseIn('endorsed', null, true, ['amount' => 23500, 'purchase_request_id' => $prId]);

        $linked = $this->balancing();
        $this->assertEquals(23500, $linked['pending']); // the expense replaces the request, not added to it
        $this->assertEquals(500000 - 23500, $linked['available']);

        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '0004471', 'date_issued' => '2026-11-28'])
            ->assertOk()->assertJsonPath('message', 'Check 0004471 recorded. It is now spent.');

        $paid = $this->balancing();
        $this->assertEquals(23500, $paid['spent']);
        $this->assertEquals(0, $paid['pending']);
        $this->assertEquals(500000 - 23500, $paid['available']);
        $this->assertSame(0, $this->getJson($this->url('assistant-badges'))->json('tracking'));
        // It is now in the List of disbursements, with its check.
        $row = $this->getJson($this->url('disbursements'))->assertOk()->json('disbursements.0');
        $this->assertSame(['0004471', '2026-11-28', 23500], [$row['check_no'], $row['date'], $row['amount']]);
    }

    public function test_a_missing_receipt_can_be_added_to_a_verified_expense_once(): void
    {
        $expense = $this->expenseIn('verified', null, false);
        $overview = $this->actingAs($this->assistant)->getJson($this->url('assistant-overview'))->assertOk();
        $this->assertSame(1, $overview->json('kpis.missing_receipts'));

        $this->postJson("/api/expenses/{$expense->id}/documents", ['document_type' => 'invoice', 'file' => UploadedFile::fake()->create('x.pdf', 10, 'application/pdf')])
            ->assertStatus(422);
        $this->attachReceipt($expense->id);
        $this->assertSame(0, $this->getJson($this->url('assistant-overview'))->json('kpis.missing_receipts'));
        $this->assertSame('verified', $expense->fresh()->workflow_status);

        // Once the receipt is on file the verified expense is closed again.
        $this->postJson("/api/expenses/{$expense->id}/documents", ['document_type' => 'receipt', 'file' => UploadedFile::fake()->create('y.pdf', 10, 'application/pdf')])
            ->assertStatus(422);
    }

    public function test_expense_rows_flag_a_paid_expense_without_a_receipt_like_compliance(): void
    {
        $missing = $this->expenseIn('verified', null, false);
        $withReceipt = $this->expenseIn('verified', null, false);
        $waiting = $this->expenseIn('submitted', null, false);
        $this->actingAs($this->assistant);
        $this->attachReceipt($withReceipt->id);

        $items = collect($this->getJson($this->url('my-submissions?tab=all&type=expense'))->assertOk()->json('items'))->keyBy('id');
        $this->assertTrue($items[$missing->id]['receipt_missing']);
        $this->assertFalse($items[$withReceipt->id]['receipt_missing']);
        // Not paid yet: no receipt is due.
        $this->assertFalse($items[$waiting->id]['receipt_missing']);
        // The same count as the overview's missing receipts.
        $flagged = $items->where('receipt_missing', true)->count();
        $this->assertSame($flagged, $this->getJson($this->url('assistant-overview'))->json('kpis.missing_receipts'));
    }

    public function test_a_late_receipt_writes_one_audit_entry_and_notifies_finance(): void
    {
        $expense = $this->expenseIn('verified', null, false);
        $audit = AuditTrail::count();

        $this->actingAs($this->assistant);
        $this->attachReceipt($expense->id);

        // Exactly one audit entry: the document, marked as a late receipt.
        $this->assertSame($audit + 1, AuditTrail::count());
        $entry = AuditTrail::latest('id')->first();
        $this->assertSame('created', $entry->action);
        $this->assertSame('Document', $entry->model_type);
        $this->assertSame($this->assistant->id, (int) $entry->user_id);
        $this->assertSame((int) $this->project->id, (int) $entry->project_id);
        $this->assertSame(DocumentController::LATE_RECEIPT, $entry->reason);

        // Every Finance/Admin of the project, once each; nobody else.
        foreach ([$this->finance, $this->finance2] as $user) {
            $notes = $user->fresh()->notifications;
            $this->assertCount(1, $notes);
            $this->assertSame('late_receipt', $notes[0]->data['event']);
            $this->assertSame($expense->id, (int) $notes[0]->data['expense_id']);
        }
        foreach ([$this->assistant, $this->projectLeader, $this->outsider] as $user) {
            $this->assertCount(0, $user->fresh()->notifications);
        }

        // A receipt on an older expense waiting for its check is an ordinary upload: no reason, no notification.
        $waiting = $this->expenseIn('submitted', null, false);
        $this->attachReceipt($waiting->id);
        $this->assertNull(AuditTrail::latest('id')->first()->reason);
        $this->assertCount(1, $this->finance->fresh()->notifications);
    }

    public function test_the_completed_tab_holds_every_finished_record_with_its_own_status(): void
    {
        $verified = $this->expenseIn('verified');
        $make = fn (string $stage) => AuditLogger::muted(fn () => PurchaseRequest::create([
            'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
            'description' => 'GPS units', 'quantity' => 1, 'estimated_amount' => 1000, 'workflow_status' => $stage,
        ]));
        $fulfilled = $make('fulfilled');
        $cancelled = $make('cancelled');
        $make('endorsed'); // approved, not finished
        $batch = AuditLogger::muted(fn () => PayrollBatch::create([
            'project_id' => $this->project->id, 'pay_year' => 2026, 'pay_month' => 10,
            'prepared_by' => $this->assistant->id, 'workflow_status' => 'verified',
        ]));

        $tab = $this->actingAs($this->assistant)->getJson($this->url('my-submissions?tab=completed'))->assertOk();
        $tab->assertJsonPath('counts.completed', 4)->assertJsonPath('counts.approved', 1);
        $this->assertArrayNotHasKey('verified', $tab->json('counts'));
        $status = collect($tab->json('items'))->mapWithKeys(fn ($item) => [$item['key'] => [$item['tab'], $item['workflow_status']]]);
        $this->assertEquals([
            "expense-{$verified->id}" => ['completed', 'verified'],
            "purchase_request-{$fulfilled->id}" => ['completed', 'fulfilled'],
            "purchase_request-{$cancelled->id}" => ['completed', 'cancelled'],
            "payroll-{$batch->id}" => ['completed', 'verified'],
        ], $status->all());

        $this->getJson($this->url('my-submissions?tab=verified'))->assertStatus(422);
    }

    public function test_documents_list_covers_the_projects_records_with_filters(): void
    {
        $this->attachReceipt($this->expenseIn('submitted', null, false)->id);
        $prId = $this->purchaseRequestDraft();

        $all = $this->actingAs($this->assistant)->getJson($this->url('documents'))->assertOk();
        $this->assertCount(2, $all->json('documents'));
        $this->getJson($this->url('documents?record=purchase_request'))->assertOk()
            ->assertJsonCount(1, 'documents')->assertJsonPath('documents.0.record.id', $prId);
        $this->getJson($this->url('documents?document_type=receipt'))->assertOk()
            ->assertJsonCount(1, 'documents')->assertJsonPath('documents.0.record.type', 'expense');
        $this->actingAs($this->outsider)->getJson($this->url('documents'))->assertForbidden();
    }

    // ---------------------------------------------------------------- helpers

    private function attachReceipt(int $expenseId): void
    {
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expenseId}/documents", [
            'document_type' => 'receipt',
            'file' => UploadedFile::fake()->create('receipt.pdf', 20, 'application/pdf'),
        ])->assertCreated();
    }

    /** A draft with its quotation, made through the API. */
    private function purchaseRequestDraft(array $overrides = []): int
    {
        $id = $this->actingAs($this->assistant)->postJson($this->url('purchase-requests'), array_merge([
            'lib_category_id' => $this->lineItem->id, 'description' => 'GPS units', 'quantity' => 2, 'estimated_amount' => 24000,
        ], $overrides))->assertCreated()->json('purchase_request.id');
        $this->postJson("/api/purchase-requests/{$id}/documents", [
            'document_type' => 'quotation',
            'file' => UploadedFile::fake()->create('quote.pdf', 20, 'application/pdf'),
        ])->assertCreated();

        return $id;
    }

    /** A draft taken to the Office of the President. */
    private function purchaseRequestRouted(array $overrides = []): int
    {
        $id = $this->purchaseRequestDraft($overrides);
        $this->startRouting(PurchaseRequest::findOrFail($id))->assertCreated();

        return $id;
    }

    /** November prepared and taken to OVCRED. */
    private function routedBatch(): PayrollBatch
    {
        $this->setHonorarium($this->researcher, 30000);
        $this->actingAs($this->assistant)
            ->postJson($this->url('payroll'), ['month' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertCreated();
        $batch = PayrollBatch::where('project_id', $this->project->id)->firstOrFail();
        $this->startRouting($batch)->assertCreated();

        return $batch->fresh();
    }

    private function balancing(): array
    {
        $row = collect($this->actingAs($this->assistant)->getJson($this->url('balancing'))->assertOk()->json('line_items'))
            ->firstWhere('id', $this->lineItem->id);

        return ['spent' => $row['spent'], 'pending' => $row['pending'], 'available' => $row['available']];
    }
}

<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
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
 * Project Leader pages: Overview (in routing, newest disbursements), the
 * List of disbursements and its In routing tab, Transactions and the
 * notification targets. The Project Leader reads; nothing is reviewed here.
 */
class ProjectLeaderPagesTest extends TestCase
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

    public function test_the_overview_counts_what_is_in_routing_and_lists_the_newest_disbursements(): void
    {
        $this->purchaseRequestIn('routing');
        $this->routedBatch(); // 30,000
        foreach (range(1, 6) as $day) {
            $this->expenseIn('verified', null, true, ['expense_date' => sprintf('2026-10-%02d', $day), 'amount' => 100 * $day]);
        }
        $this->expenseIn('submitted'); // waiting for its check: not a disbursement yet

        $overview = $this->actingAs($this->projectLeader)
            ->getJson("/api/projects/{$this->project->id}/leader-overview")
            ->assertOk();

        $this->assertSame(2, $overview->json('kpis.in_routing'));
        $this->assertEquals(33500, $overview->json('kpis.in_routing_amount'));
        $this->assertNull($overview->json('kpis.to_review'));
        $this->assertNull($overview->json('review'));
        // The 5 newest disbursements, newest first (the same rows as the List of disbursements).
        $this->assertSame(['2026-10-06', '2026-10-05', '2026-10-04', '2026-10-03', '2026-10-02'], array_column($overview->json('disbursements'), 'date'));
        $list = $this->getJson("/api/projects/{$this->project->id}/disbursements")->assertOk();
        $this->assertSame(array_slice($list->json('disbursements'), 0, 5), $overview->json('disbursements'));

        // Only this project's Project Leader may open the overview.
        foreach ([$this->assistant, $this->finance, $this->outsider] as $user) {
            $this->actingAs($user)->getJson("/api/projects/{$this->project->id}/leader-overview")->assertForbidden();
        }
    }

    public function test_the_review_queue_is_gone(): void
    {
        $expense = $this->expenseIn('submitted');
        $this->actingAs($this->projectLeader);

        $this->getJson("/api/projects/{$this->project->id}/review-queue")->assertNotFound();
        $this->getJson("/api/projects/{$this->project->id}/review-queue/expense/{$expense->id}")->assertNotFound();
        $this->assertContains($this->postJson("/api/expenses/{$expense->id}/endorse")->status(), [404, 405]);
        $this->assertContains($this->postJson("/api/expenses/{$expense->id}/return", ['reason' => 'x'])->status(), [404, 405]);
        $this->assertSame('submitted', $expense->fresh()->workflow_status);
    }

    public function test_the_project_leader_sees_payroll_and_purchase_requests_in_routing_but_never_acts(): void
    {
        // Even a batch that pays the Project Leader: no approval, view only.
        $this->rate($this->projectLeader, 45000);
        $batch = $this->routedBatch();
        $request = $this->purchaseRequestIn('routing');
        $this->actingAs($this->projectLeader);

        $rows = collect($this->getJson("/api/projects/{$this->project->id}/routing")->assertOk()->json('routing'))->keyBy(fn ($row) => $row['kind'] . '-' . $row['id']);
        $payroll = $rows["payroll-{$batch->id}"];
        $this->assertSame(['Payroll November 2026', 'OVCRED', now()->subDay()->toDateString()], [$payroll['title'], $payroll['current_office'], $payroll['current_received_at']]);
        $this->assertSame('routing', $rows["purchase_request-{$request->id}"]['workflow_status']);

        $this->postJson("/api/payroll-batches/{$batch->id}/endorse")->assertNotFound();
        $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", ['office' => 'BUDGET', 'received_at' => now()->toDateString()])->assertForbidden();
        $this->postJson("/api/payroll-batches/{$batch->id}/back-to-draft", ['remarks' => 'x'])->assertForbidden();
        $this->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'x'])->assertForbidden();
        $this->assertSame('routing', $batch->fresh()->workflow_status);
        // Told when routing started (in-app).
        $this->assertSame(1, $this->projectLeader->notifications()->get()->where('data.kind', 'payroll')->where('data.event', 'routing_started')->count());
    }

    public function test_a_realignment_above_the_available_amount_is_refused(): void
    {
        $to = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'MOOE', 'line_item_name' => 'Travel', 'allocated_amount' => 1000,
        ]));
        $this->expenseIn('verified', null, true, ['amount' => 100000]);
        $available = $this->actingAs($this->projectLeader)
            ->getJson("/api/projects/{$this->project->id}/balancing?line_item={$this->lineItem->id}")
            ->json('line_items.0.available');
        $this->assertSame(400000.0, (float) $available);

        $payload = [
            'type' => 'realignment', 'from_lib_category_id' => $this->lineItem->id, 'to_lib_category_id' => $to->id,
            'justification' => 'Move savings to field travel.',
        ];
        $this->postJson("/api/projects/{$this->project->id}/budget-requests", $payload + ['amount' => 400000.01])
            ->assertStatus(422)->assertJsonValidationErrors('amount');
        $this->postJson("/api/projects/{$this->project->id}/budget-requests", $payload + ['amount' => 400000])
            ->assertCreated()->assertJsonPath('budget_request.status', 'pending');
    }

    public function test_transactions_are_verified_expenses_newest_first_10_per_page_with_filters(): void
    {
        foreach (range(1, 27) as $day) {
            $this->expenseIn('verified', null, true, ['expense_date' => sprintf('2026-10-%02d', $day), 'amount' => 100]);
        }
        $this->expenseIn('submitted', null, true, ['expense_date' => '2026-10-28']);
        $this->expenseIn('verified', null, true, ['expense_date' => '2026-10-28', 'lib_category_id' => $this->ps->id, 'amount' => 500]);

        $first = $this->actingAs($this->researcher)->getJson("/api/projects/{$this->project->id}/transactions")->assertOk();
        $this->assertCount(10, $first->json('transactions'));
        // The amount is the total of every filtered row, not of the page.
        $this->assertEquals(['page' => 1, 'per_page' => 10, 'total' => 28, 'last_page' => 3, 'amount' => 3200], $first->json('meta'));
        $this->assertSame('2026-10-28', $first->json('transactions.0.date'));
        $this->assertCount(10, $this->getJson("/api/projects/{$this->project->id}/transactions?page=2")->json('transactions'));
        $this->assertCount(8, $this->getJson("/api/projects/{$this->project->id}/transactions?page=3")->json('transactions'));

        $this->getJson("/api/projects/{$this->project->id}/transactions?category=PS")->assertJsonPath('meta.total', 1);
        $this->getJson("/api/projects/{$this->project->id}/transactions?line_item={$this->lineItem->id}&from=2026-10-20&to=2026-10-27")
            ->assertJsonPath('meta.total', 8);
        $this->getJson("/api/projects/{$this->project->id}/transactions?from=2026-10-20&to=2026-10-01")->assertStatus(422);
        $this->actingAs($this->outsider)->getJson("/api/projects/{$this->project->id}/transactions")->assertForbidden();
    }

    public function test_a_notification_names_the_record_it_is_about(): void
    {
        $expense = $this->expenseIn('submitted');
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '71', 'date_issued' => '2026-11-20'])->assertOk();

        $this->actingAs($this->projectLeader)->getJson('/api/notifications')
            ->assertOk()
            ->assertJsonPath('notifications.0.record', ['type' => 'expense', 'id' => $expense->id])
            ->assertJsonPath('notifications.0.project_id', $this->project->id)
            ->assertJsonPath('notifications.0.link', "/disbursements?project={$this->project->id}");
    }

    public function test_notification_links_open_the_list_of_disbursements(): void
    {
        // Payroll routing started: the In routing tab.
        $this->rate($this->researcher, 30000);
        $batch = $this->routedBatch();
        $started = $this->projectLeader->notifications()->get()->firstWhere('data.event', 'routing_started');
        $this->assertSame("/disbursements?project={$this->project->id}&tab=routing", $started->data['link']);

        // Its check: the list itself.
        $this->actingAs($this->assistant);
        foreach (['BUDGET', 'ACCOUNTING', 'CASHIER'] as $office) {
            $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", ['office' => $office, 'received_at' => now()->toDateString()])->assertOk();
        }
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-77', 'date_issued' => now()->toDateString()])->assertOk();
        // "Payroll added" and "Routing completed" open the record itself (read only); the rest the list.
        $notices = $this->projectLeader->fresh()->notifications()->get();
        $recordLink = \App\Support\RecordLinks::record($batch->fresh());
        $this->assertStringStartsWith("/payroll?project={$this->project->id}&month=", $recordLink);
        $this->assertStringEndsWith("&open=payroll-{$batch->id}", $recordLink);
        foreach ($notices as $notice) {
            $onRecord = in_array($notice->data['event'], ['created', 'routing_completed'], true);
            $onRecord
                ? $this->assertSame($recordLink, $notice->data['link'])
                : $this->assertStringStartsWith("/disbursements?project={$this->project->id}", $notice->data['link']);
        }
        $links = $notices->pluck('data.link')->unique()->values()->all();
        $this->assertNotContains('/transactions', array_map(fn ($l) => strtok($l, '?'), $links));
    }

    // ------------------------------------------------------------ Project Leader no longer records expenses

    public function test_the_project_leader_no_longer_records_expenses_but_attaches_a_receipt_to_one_they_recorded(): void
    {
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload())->assertStatus(405);

        // An older expense they recorded, waiting for its check, may still get its receipt.
        $own = $this->expenseIn('endorsed', $this->projectLeader, false);
        $this->post("/api/expenses/{$own->id}/documents", [
            'file' => UploadedFile::fake()->create('or.pdf', 20, 'application/pdf'), 'document_type' => 'receipt',
        ], ['Accept' => 'application/json'])->assertCreated();

        // Not on someone else's.
        $theirs = $this->expenseIn('submitted', null, false);
        $this->post("/api/expenses/{$theirs->id}/documents", [
            'file' => UploadedFile::fake()->create('or2.pdf', 20, 'application/pdf'), 'document_type' => 'receipt',
        ], ['Accept' => 'application/json'])->assertForbidden();

        // Nor enter its check: that is the Research Assistant's.
        $this->postJson("/api/expenses/{$own->id}/enter-check", ['check_no' => '1', 'date_issued' => '2026-11-20'])->assertForbidden();
    }

    // ------------------------------------------------------------ sidebar badges

    public function test_the_badges_count_unseen_decisions_only(): void
    {
        $this->expenseIn('submitted');
        $this->purchaseRequestIn('routing'); // not reviewed by the Project Leader
        $this->actingAs($this->projectLeader);

        $badges = $this->getJson("/api/projects/{$this->project->id}/leader-badges")->assertOk()->assertJsonPath('requests', 0)->json();
        $this->assertArrayNotHasKey('submissions', $badges);

        // Two requests decided by the Program Leader: 2 unseen until My requests is opened.
        $ids = [];
        // A release takes one open liquidation at a time: a second released release for the second one.
        $releases = [
            \App\Models\ProjectTranche::where('project_id', $this->project->id)->where('status', 'released')->value('id'),
            $this->releaseFunds(null, 1000)->id,
        ];
        foreach (['Supplies top-up', 'Field travel'] as $i => $title) {
            $ids[] = $this->postJson("/api/projects/{$this->project->id}/budget-requests", [
                'type' => 'liquidation', 'title' => $title, 'amount' => 1000, 'justification' => 'Liquidate the first tranche.',
                // Funds are released (setUp), so a liquidation names its release.
                'project_tranche_id' => $releases[$i],
                'files' => [UploadedFile::fake()->create('l.pdf', 20, 'application/pdf')],
            ], ['Accept' => 'application/json'])->assertCreated()->json('budget_request.id');
        }
        $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$ids[0]}/decision", ['decision' => 'approved'])->assertOk();
        $this->postJson("/api/program/approvals/{$ids[1]}/decision", ['decision' => 'rejected', 'remarks' => 'Missing OR.'])->assertOk();

        $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/leader-badges")->assertJsonPath('requests', 2);
        $this->postJson("/api/projects/{$this->project->id}/budget-requests/seen")->assertOk()->assertJsonPath('requests', 0);
        $this->getJson("/api/projects/{$this->project->id}/leader-badges")->assertJsonPath('requests', 0);

        $this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/leader-badges")->assertForbidden();
    }

    // ------------------------------------------------------------ helpers

    private function purchaseRequestIn(string $stage): PurchaseRequest
    {
        return AuditLogger::muted(fn () => PurchaseRequest::create([
            'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
            'description' => 'Microscope slides', 'quantity' => 10, 'estimated_amount' => 3500,
            'workflow_status' => $stage, 'submitted_at' => now(),
        ]));
    }

    private function rate(User $user, float $monthly): void
    {
        $this->setHonorarium($user, $monthly);
    }

    /** November's payroll prepared by the Research Assistant and taken to OVCRED. */
    private function routedBatch(string $month = '2026-11'): PayrollBatch
    {
        $this->rate($this->researcher, 30000);
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => $month, 'lib_category_id' => $this->ps->id])
            ->assertCreated();
        [$year, $number] = array_map('intval', explode('-', $month));
        $batch = PayrollBatch::where('project_id', $this->project->id)->where('pay_year', $year)->where('pay_month', $number)->firstOrFail();
        $this->startRouting($batch)->assertCreated();

        return $batch->fresh();
    }
}

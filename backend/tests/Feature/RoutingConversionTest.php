<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Notifications\WorkflowNotification;
use App\Services\AuditLogger;
use App\Services\RoutingConversionService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * The move to document routing (RoutingConversionService, run by the
 * migration and by workflow:convert-to-routing): purchase requests and
 * payroll made under the old approvals become drafts or wait in routing,
 * pending payroll and expense escalations are closed, waiting notices are
 * read; older draft/returned expenses are archived (their purchase request
 * items open again) and submitted/approved ones wait for their check. A dry
 * run writes nothing; a second run finds nothing.
 */
class RoutingConversionTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
        ]));
    }

    public function test_old_records_become_drafts_or_wait_in_routing_and_nothing_else_moves(): void
    {
        $approvedAt = now()->subDays(5)->startOfSecond();
        $pr = [
            'returned' => $this->request('returned', ['return_reason' => 'Second quotation.']),
            'submitted' => $this->request('submitted'),
            'endorsed' => $this->request('endorsed', ['pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => $approvedAt]),
            'draft' => $this->request('draft'),
            'fulfilled' => $this->request('fulfilled'),
            'cancelled' => $this->request('cancelled'),
        ];
        $batch = [
            'returned' => $this->batch(7, 'returned'),
            'submitted' => $this->batch(8, 'submitted', ['submitted_at' => $approvedAt]),
            'endorsed' => $this->batch(9, 'endorsed', ['pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => $approvedAt]),
            'verified' => $this->batch(10, 'verified'),
        ];

        $result = app(RoutingConversionService::class)->convert();

        $this->assertSame([
            'purchase_requests_to_draft' => 2, 'purchase_requests_to_routing' => 1,
            'payroll_to_draft' => 1, 'payroll_to_routing' => 2,
            'escalations_closed' => 0, 'expenses_archived' => 0, 'purchase_request_items_released' => 0,
            'fulfilled_requests_to_routing' => 0, 'expense_escalations_closed' => 0, 'notifications_read' => 0,
        ], $result['counts']);
        $this->assertSame([], $result['info']);
        $this->assertCount(6, $result['lines']);
        $this->assertContains("{$pr['endorsed']->reference()} (project {$this->project->id}): endorsed -> routing", $result['lines']);

        $status = fn ($records) => array_map(fn ($r) => $r->fresh()->workflow_status, $records);
        $this->assertSame(['returned' => 'draft', 'submitted' => 'draft', 'endorsed' => 'routing', 'draft' => 'draft', 'fulfilled' => 'fulfilled', 'cancelled' => 'cancelled'], $status($pr));
        $this->assertSame(['returned' => 'draft', 'submitted' => 'routing', 'endorsed' => 'routing', 'verified' => 'verified'], $status($batch));

        // In routing: round 1, no office yet, since it was approved (or submitted).
        $routed = $pr['endorsed']->fresh();
        $this->assertSame([1, null, $approvedAt->toDateTimeString()], [(int) $routed->routing_round, $routed->current_office, $routed->routed_at->toDateTimeString()]);
        $this->assertSame($approvedAt->toDateTimeString(), $batch['submitted']->fresh()->routed_at->toDateTimeString());
        // A returned request keeps the reason it was returned for.
        $this->assertSame('Second quotation.', $pr['returned']->fresh()->return_reason);
        // Payroll rows follow their batch.
        $this->assertSame(['routing', 'draft'], [
            Payroll::where('payroll_batch_id', $batch['endorsed']->id)->value('workflow_status'),
            Payroll::where('payroll_batch_id', $batch['endorsed']->id)->value('status'),
        ]);
        // One audit entry per record, no actor.
        $audit = AuditTrail::where('action', 'converted')->get();
        $this->assertCount(6, $audit);
        $this->assertTrue($audit->every(fn ($entry) => $entry->user_id === null));

        // The Research Assistant records the first office of the routed request.
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$routed->id}/routing-steps", ['office' => 'OP', 'received_at' => now()->toDateString()])
            ->assertOk()->assertJsonPath('routing.current_office', 'OP');

        // A second run finds nothing to do.
        $again = app(RoutingConversionService::class)->convert();
        $this->assertSame(0, array_sum($again['counts']));
        $this->assertSame(6, AuditTrail::where('action', 'converted')->count());
    }

    public function test_pending_payroll_escalations_are_closed_and_waiting_notices_read(): void
    {
        $batch = $this->batch(11, 'submitted');
        $escalation = AuditLogger::muted(fn () => ApprovalRequest::create([
            'project_id' => $this->project->id, 'type' => 'payroll', 'title' => 'Payroll November 2026: approve',
            'justification' => 'The Project Leader is paid in this batch.', 'amount' => 0,
            'payload' => ['payroll_batch_id' => $batch->id, 'step' => 'approve', 'month' => '2026-11'],
            'requested_by' => $this->assistant->id, 'status' => 'pending',
        ]));
        $waiting = $this->notify($this->projectLeader, ['kind' => 'payroll', 'event' => 'submitted', 'payroll_batch_id' => $batch->id]);
        $prWaiting = $this->notify($this->projectLeader, ['kind' => 'purchase_request', 'event' => 'submitted', 'purchase_request_id' => 1]);
        $decided = $this->notify($this->assistant, ['kind' => 'purchase_request', 'event' => 'returned', 'purchase_request_id' => 1]);
        $expense = $this->notify($this->projectLeader, ['kind' => 'expense', 'event' => 'submitted', 'expense_id' => 1]);

        $result = app(RoutingConversionService::class)->convert();

        $this->assertSame(1, $result['counts']['escalations_closed']);
        // Expenses no longer wait for the Project Leader either: that notice is read too.
        $this->assertSame(3, $result['counts']['notifications_read']);
        $closed = $escalation->fresh();
        $this->assertSame([ApprovalRequest::STORED_RETURNED, RoutingConversionService::CLOSED_NOTE], [$closed->getRawOriginal('status'), $closed->review_notes]);
        $read = fn (string $id) => DB::table('notifications')->where('id', $id)->value('read_at') !== null;
        $this->assertSame([true, true, false, true], [$read($waiting), $read($prWaiting), $read($decided), $read($expense)]);
    }

    public function test_older_expenses_are_archived_or_wait_for_their_check_and_a_second_run_finds_nothing(): void
    {
        $expense = [
            'draft' => $this->expenseIn('draft'),
            'returned' => $this->expenseIn('returned', null, true, ['return_reason' => 'Blurred receipt.']),
            'submitted' => $this->expenseIn('submitted'),
            'endorsed' => $this->expenseIn('endorsed'),
            'verified' => $this->expenseIn('verified'),
        ];
        // A fulfilled request whose two items were paid by the returned expense.
        $fulfilled = $this->request('fulfilled', ['estimated_amount' => 1500, 'pl_reviewed_at' => now()->subDays(4)]);
        AuditLogger::muted(function () use ($fulfilled, $expense) {
            foreach ([500, 1000] as $i => $cost) {
                \App\Models\PurchaseRequestItem::create([
                    'purchase_request_id' => $fulfilled->id, 'lib_category_id' => $this->lineItem->id, 'sort_order' => $i,
                    'quantity' => 1, 'unit' => 'pc', 'description' => "Item {$i}", 'unit_cost' => $cost, 'estimated_cost' => $cost,
                    'expense_id' => $expense['returned']->id,
                ]);
            }
            $expense['returned']->update(['purchase_request_id' => $fulfilled->id]);
        });
        $escalation = AuditLogger::muted(fn () => ApprovalRequest::create([
            'project_id' => $this->project->id, 'type' => 'expense', 'title' => 'Expense: verify',
            'justification' => 'Finance recorded it.', 'amount' => 1200,
            'payload' => ['expense_id' => $expense['submitted']->id, 'step' => 'verify'],
            'requested_by' => $this->assistant->id, 'status' => 'pending',
        ]));
        $spent = app(\App\Services\ProjectFinancialService::class)->spent($this->project);

        // Dry run first: the same counts, nothing written.
        $dry = app(RoutingConversionService::class)->convert(true);
        $expected = [
            'purchase_requests_to_draft' => 0, 'purchase_requests_to_routing' => 0, 'payroll_to_draft' => 0, 'payroll_to_routing' => 0,
            'escalations_closed' => 0, 'expenses_archived' => 2, 'purchase_request_items_released' => 2,
            'fulfilled_requests_to_routing' => 1, 'expense_escalations_closed' => 1, 'notifications_read' => 0,
        ];
        $this->assertSame($expected, $dry['counts']);
        $this->assertSame('draft', $expense['draft']->fresh()->workflow_status);
        $this->assertSame(0, AuditTrail::where('action', 'converted')->count());

        $result = app(RoutingConversionService::class)->convert();
        $this->assertSame($expected, $result['counts']);
        $this->assertSame($dry['lines'], $result['lines']);
        $this->assertContains("EXP-{$expense['returned']->id} (project {$this->project->id}): returned -> archived (2 items of {$fulfilled->reference()} open again)", $result['lines']);
        $this->assertContains("{$fulfilled->reference()} (project {$this->project->id}): fulfilled -> routing (its open items are paid by its check)", $result['lines']);
        // Submitted and approved expenses are not changed: listed as waiting for their check.
        $this->assertSame([
            "EXP-{$expense['submitted']->id} (project {$this->project->id}): submitted, waits for its check (Research Assistant: Enter check)",
            "EXP-{$expense['endorsed']->id} (project {$this->project->id}): endorsed, waits for its check (Research Assistant: Enter check)",
        ], $result['info']);

        $status = fn ($records) => array_map(fn ($r) => $r->fresh()->workflow_status, $records);
        $this->assertSame(['draft' => 'archived', 'returned' => 'archived', 'submitted' => 'submitted', 'endorsed' => 'endorsed', 'verified' => 'verified'], $status($expense));
        // Archived expenses keep their data, are never counted and still listed.
        $this->assertSame('Blurred receipt.', $expense['returned']->fresh()->return_reason);
        $this->assertEquals($spent, app(\App\Services\ProjectFinancialService::class)->spent($this->project));
        $this->assertSame(0, \App\Models\PurchaseRequestItem::whereNotNull('expense_id')->count());
        $this->assertSame([PurchaseRequest::ROUTING, null], [$fulfilled->fresh()->workflow_status, $fulfilled->fresh()->current_office]);
        $this->assertSame(RoutingConversionService::EXPENSE_CLOSED_NOTE, $escalation->fresh()->review_notes);
        $listed = collect($this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/expenses")->assertOk()->json('expenses'))->pluck('workflow_status', 'id');
        $this->assertSame('archived', $listed[$expense['draft']->id]);

        // A second run finds nothing to do; the waiting expenses are still listed.
        $again = app(RoutingConversionService::class)->convert();
        $this->assertSame(0, array_sum($again['counts']));
        $this->assertCount(2, $again['info']);
        $this->assertSame(4, AuditTrail::where('action', 'converted')->count()); // 2 expenses, 1 request, 1 escalation
    }

    public function test_a_dry_run_writes_nothing_and_the_command_prints_the_counts(): void
    {
        $request = $this->request('endorsed');
        $batch = $this->batch(12, 'returned');
        $note = $this->notify($this->projectLeader, ['kind' => 'payroll', 'event' => 'submitted', 'payroll_batch_id' => $batch->id]);
        $draft = $this->expenseIn('draft');
        $waiting = $this->expenseIn('submitted');
        $p = $this->project->id;

        $this->artisan('workflow:convert-to-routing', ['--dry-run' => true])
            ->expectsOutput('Dry run: nothing was written.')
            ->expectsOutput("  {$request->reference()} (project {$p}): endorsed -> routing")
            ->expectsOutput("  EXP-{$draft->id} (project {$p}): draft -> archived")
            ->expectsOutput('Unchanged, waiting for their check: 1')
            ->expectsOutput("  EXP-{$waiting->id} (project {$p}): submitted, waits for its check (Research Assistant: Enter check)")
            ->assertSuccessful();
        $this->assertSame(['endorsed', 'returned', 'draft'], [$request->fresh()->workflow_status, $batch->fresh()->workflow_status, $draft->fresh()->workflow_status]);
        $this->assertNull(DB::table('notifications')->where('id', $note)->value('read_at'));
        $this->assertSame(0, AuditTrail::where('action', 'converted')->count());

        $this->artisan('workflow:convert-to-routing')->assertSuccessful();
        $this->assertSame(['routing', 'draft', 'archived', 'submitted'], [$request->fresh()->workflow_status, $batch->fresh()->workflow_status, $draft->fresh()->workflow_status, $waiting->fresh()->workflow_status]);
    }

    // ------------------------------------------------------------ helpers

    private function request(string $status, array $extra = []): PurchaseRequest
    {
        return AuditLogger::muted(fn () => PurchaseRequest::create(array_merge([
            'project_id' => $this->project->id, 'lib_category_id' => $this->lineItem->id, 'requested_by' => $this->assistant->id,
            'description' => 'Reagents', 'quantity' => 1, 'estimated_amount' => 1000, 'workflow_status' => $status,
            'submitted_at' => $status === 'draft' ? null : now()->subDays(6),
        ], $extra)));
    }

    private function batch(int $month, string $status, array $extra = []): PayrollBatch
    {
        return AuditLogger::muted(function () use ($month, $status, $extra) {
            $batch = PayrollBatch::create(array_merge([
                'project_id' => $this->project->id, 'pay_year' => 2026, 'pay_month' => $month,
                'prepared_by' => $this->assistant->id, 'workflow_status' => $status,
            ], $extra));
            Payroll::create([
                'project_id' => $this->project->id, 'payroll_batch_id' => $batch->id, 'personnel_id' => $this->researcher->id,
                'computed_by' => $this->assistant->id, 'lib_category_id' => $this->ps->id, 'pay_year' => 2026, 'pay_month' => $month,
                'basic_rate' => 30000, 'gross_pay' => 30000, 'net_pay' => 30000,
                'workflow_status' => $status, 'status' => Payroll::STATUS_FOR_WORKFLOW[$status] ?? 'draft',
            ]);

            return $batch;
        });
    }

    /** An unread database notification with this data; its id. */
    private function notify($user, array $data): string
    {
        $id = (string) Str::uuid();
        DB::table('notifications')->insert([
            'id' => $id, 'type' => WorkflowNotification::class, 'notifiable_type' => $user->getMorphClass(), 'notifiable_id' => $user->id,
            'data' => json_encode($data + ['message' => 'x']), 'read_at' => null, 'created_at' => now(), 'updated_at' => now(),
        ]);

        return $id;
    }
}

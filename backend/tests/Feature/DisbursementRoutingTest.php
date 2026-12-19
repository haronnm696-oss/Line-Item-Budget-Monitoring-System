<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Models\RoutingStep;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\ProjectFinancialService;
use App\Services\PurchaseRequestService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Document routing (DisbursementRoutingService): the Research Assistant
 * records each office in order, then the Cashier's check, which creates
 * verified expenses. Nothing is spent while in routing, but a new request
 * may not use money in routing.
 */
class DisbursementRoutingTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private const PR_ROUTE = ['OP', 'OVCRED', 'BUDGET', 'ACCOUNTING', 'CASHIER'];
    private const PAYROLL_ROUTE = ['OVCRED', 'BUDGET', 'ACCOUNTING', 'CASHIER'];

    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
        ]));
    }

    // ------------------------------------------------------------ purchase request

    public function test_only_research_assistants_record_steps_and_the_old_approval_routes_are_gone(): void
    {
        $request = $this->draftRequest();
        $batch = $this->draftBatch();

        foreach ([$this->projectLeader, $this->finance] as $user) {
            $this->actingAs($user)->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))->assertForbidden();
            $this->actingAs($user)->postJson("/api/payroll-batches/{$batch->id}/routing-steps", $this->step('OVCRED'))->assertForbidden();
        }
        foreach (['submit', 'endorse', 'return'] as $old) {
            $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/{$old}")->assertNotFound();
        }
        foreach (['submit', 'endorse', 'return', 'verify', 'reject'] as $old) {
            $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/{$old}")->assertNotFound();
        }
        // No payroll file upload any more.
        $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/documents", [])->assertStatus(405);
    }

    public function test_a_purchase_request_goes_through_the_offices_and_the_check_makes_it_spent(): void
    {
        $request = $this->draftRequest([[$this->lineItem->id, 3, 1500]]);
        $finance = app(ProjectFinancialService::class);
        $spentBefore = $finance->spent($this->project);

        $audit = AuditTrail::count();
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP', 6, 'Hand-carried'))
            ->assertCreated()
            ->assertJsonPath('routing.workflow_status', 'routing')
            ->assertJsonPath('routing.current_office', 'OP')
            ->assertJsonPath('routing.next_office', 'OVCRED')
            ->assertJsonPath('routing.round', 1);
        $this->assertSame($audit + 1, AuditTrail::count());
        $this->assertSame('routed', AuditTrail::latest('id')->value('action'));
        $this->assertNotifiedOnly('routing_started', $request->id, [$this->projectLeader, $this->finance, $this->finance2]);

        // In routing: not spent, not shown as committed, but held for new requests.
        $balance = $finance->sourceBalance($this->project, $this->lineItem->id, 'funder');
        $this->assertSame(500000.0, $balance['available']);
        $this->assertSame(4500.0, $balance['in_routing']);
        $this->assertSame(495500.0, $balance['available_for_new']);
        $this->assertSame($spentBefore, $finance->spent($this->project));

        foreach (['OVCRED', 'BUDGET', 'ACCOUNTING'] as $days => $office) {
            $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step($office, 5 - $days))->assertOk();
        }
        $this->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-1', 'date_issued' => $this->day(1)])
            ->assertStatus(422)
            ->assertJsonValidationErrors('check_no');
        $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('CASHIER', 2))->assertOk();

        $audit = AuditTrail::count();
        DB::table('notifications')->delete();
        $response = $this->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-0001', 'date_issued' => $this->day(1)])
            ->assertOk()
            ->assertJsonPath('routing.workflow_status', 'paid')
            ->assertJsonPath('routing.check_no', 'CHK-0001');
        $this->assertCount(1, $response->json('expenses'));
        // One "created" for the expense, one "check_issued" for the request.
        $this->assertSame(['created', 'check_issued'], AuditTrail::where('id', '>', $audit)->orderBy('id')->pluck('action')->all());
        $this->assertNotifiedOnly('check_issued', $request->id, [$this->projectLeader, $this->finance, $this->finance2]);

        $expense = Expense::where('purchase_request_id', $request->id)->firstOrFail();
        $this->assertSame(['verified', 'verified', 'purchase_request', 'CHK-0001', 'Iligan Lab Supply', 'Laboratory glassware set', 4500.0, $this->day(1), $this->assistant->id],
            [$expense->workflow_status, $expense->status, $expense->source, $expense->check_no, $expense->payee, $expense->description, (float) $expense->amount, $expense->date_issued->toDateString(), (int) $expense->recorded_by]);
        $this->assertSame($expense->id, (int) $request->items()->first()->expense_id);
        $this->assertSame(round($spentBefore + 4500, 2), $finance->spent($this->project));
        $this->assertSame(0.0, $finance->sourceBalance($this->project, $this->lineItem->id, 'funder')['in_routing']);
        $this->assertSame('Paid (check issued)', \App\Services\PurchaseRequestService::label($request->fresh()));
    }

    public function test_one_check_creates_one_expense_per_line_item_with_the_same_number(): void
    {
        $travel = AuditLogger::muted(fn () => LibCategory::create(['project_id' => $this->project->id, 'category_type' => 'MOOE', 'line_item_name' => 'Travel', 'allocated_amount' => 100000]));
        $request = $this->draftRequest([[$this->lineItem->id, 2, 1000], [$travel->id, 1, 3000], [$this->lineItem->id, 1, 500]]);
        $this->routeTo($request, 'CASHIER');

        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-77', 'date_issued' => $this->day(0)])->assertOk();

        $expenses = Expense::where('purchase_request_id', $request->id)->orderBy('lib_category_id')->get();
        $this->assertSame([[$this->lineItem->id, 2500.0, 'CHK-77'], [$travel->id, 3000.0, 'CHK-77']],
            $expenses->map(fn ($e) => [(int) $e->lib_category_id, (float) $e->amount, $e->check_no])->all());
    }

    public function test_at_the_cashier_the_routing_lists_what_the_check_counts_as_spent_per_line_item(): void
    {
        $travel = AuditLogger::muted(fn () => LibCategory::create(['project_id' => $this->project->id, 'category_type' => 'MOOE', 'line_item_name' => 'Travel', 'allocated_amount' => 100000]));
        $request = $this->draftRequest([[$this->lineItem->id, 2, 1000], [$travel->id, 1, 3000], [$this->lineItem->id, 1, 500]]);

        // Before the Cashier: nothing listed (the check is not next yet).
        $this->routeTo($request, 'ACCOUNTING');
        $this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/routing")
            ->assertOk()
            ->assertJsonPath('routing.0.charges', []);

        $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('CASHIER', 0))->assertOk();
        $charges = $this->getJson("/api/projects/{$this->project->id}/routing")->assertOk()->json('routing.0.charges');
        $this->assertSame([
            ['lib_category_id' => $this->lineItem->id, 'line_item' => $this->lineItem->line_item_name, 'amount' => 2500],
            ['lib_category_id' => $travel->id, 'line_item' => 'Travel', 'amount' => 3000],
        ], $charges);

        // Paid: nothing left to charge.
        $this->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-78', 'date_issued' => $this->day(0)])
            ->assertOk()
            ->assertJsonPath('routing.charges', []);
    }

    public function test_offices_follow_in_order_and_dates_never_go_back_or_into_the_future(): void
    {
        $request = $this->draftRequest();
        $url = "/api/purchase-requests/{$request->id}/routing-steps";

        $this->actingAs($this->assistant)->postJson($url, $this->step('OVCRED'))->assertStatus(422)
            ->assertJsonPath('errors.office.0', 'The next office is Office of the President. Offices follow in order; none is skipped.');
        $this->postJson($url, ['office' => 'OP', 'received_at' => now()->addDay()->toDateString()])->assertStatus(422)->assertJsonValidationErrors('received_at');
        $this->postJson($url, $this->step('OP', 3))->assertCreated();
        $this->postJson($url, $this->step('BUDGET', 2))->assertStatus(422)->assertJsonValidationErrors('office');
        $this->postJson($url, $this->step('OVCRED', 4))->assertStatus(422)->assertJsonValidationErrors('received_at');
        $this->postJson($url, $this->step('OVCRED', 3))->assertOk();
    }

    public function test_only_a_research_assistant_records_steps_and_the_check(): void
    {
        $request = $this->draftRequest();
        foreach ([$this->projectLeader, $this->finance, $this->researcher, $this->programLeader] as $user) {
            $this->actingAs($user)->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))->assertForbidden();
        }
        $this->actingAs($this->outsider)->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))->assertForbidden();

        $this->routeTo($request, 'CASHIER');
        foreach ([$this->projectLeader, $this->finance] as $user) {
            $this->actingAs($user)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'X', 'date_issued' => $this->day(0)])->assertForbidden();
        }
    }

    public function test_a_quotation_is_needed_before_routing(): void
    {
        $request = $this->draftRequest(null, false);

        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))
            ->assertStatus(422)
            ->assertJsonPath('errors.documents.0', 'Attach a quotation or invoice before routing.');
    }

    public function test_an_older_draft_with_a_ps_item_cannot_start_routing_until_it_is_moved_to_mooe(): void
    {
        // An older draft (made before purchase requests were MOOE only): one MOOE item and one on a
        // PS line without personnel, which the old rule allowed.
        $request = $this->draftRequest([[$this->lineItem->id, 1, 1500], [$this->ps->id, 2, 1000]]);

        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))
            ->assertStatus(422)
            ->assertJsonPath('errors.items', [PurchaseRequestService::MOOE_ONLY]);
        $this->assertSame(['draft', 0], [$request->fresh()->workflow_status, RoutingStep::count()]);
        $this->assertSame(0.0, app(ProjectFinancialService::class)->sourceBalance($this->project, $this->lineItem->id, 'funder')['in_routing']);

        // Moved to a MOOE line item, it routes.
        $this->patchJson("/api/purchase-requests/{$request->id}", ['items' => [
            ['lib_category_id' => $this->lineItem->id, 'quantity' => 1, 'unit' => 'pc', 'description' => 'Item 1', 'unit_cost' => 1500],
            ['lib_category_id' => $this->lineItem->id, 'quantity' => 2, 'unit' => 'pc', 'description' => 'Item 2', 'unit_cost' => 1000],
        ]])->assertOk();
        $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))
            ->assertCreated()
            ->assertJsonPath('routing.workflow_status', 'routing');
    }

    public function test_money_in_routing_cannot_be_used_by_another_request(): void
    {
        $this->setAllocation($this->lineItem, 10000);
        $first = $this->draftRequest([[$this->lineItem->id, 1, 7000]]);
        $this->routeTo($first, 'OP');
        $second = $this->draftRequest([[$this->lineItem->id, 1, 4000]]);

        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$second->id}/routing-steps", $this->step('OP'))
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', '₱4,000.00 on Supplies is more than the ₱3,000.00 still available (₱7,000.00 is in routing). Lower the amounts or ask the Project Leader for a realignment.');
        $this->assertSame('draft', $second->fresh()->workflow_status);
    }

    public function test_the_check_is_refused_when_the_line_item_no_longer_has_the_money(): void
    {
        $request = $this->draftRequest([[$this->lineItem->id, 1, 8000]]);
        $this->routeTo($request, 'CASHIER');
        // A realignment lowered the line item while the request was in routing.
        $this->setAllocation($this->lineItem, 5000);

        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-9', 'date_issued' => $this->day(0)])
            ->assertStatus(422)
            ->assertJsonPath('errors.amount.0', '₱8,000.00 on Supplies is more than the ₱5,000.00 left on it. The check cannot be recorded. Ask the Project Leader for a realignment first.');
        $this->assertSame('routing', $request->fresh()->workflow_status);
        $this->assertSame(0, Expense::where('purchase_request_id', $request->id)->count());
    }

    public function test_a_check_number_is_used_once_per_project(): void
    {
        $first = $this->draftRequest();
        $this->routeTo($first, 'CASHIER');
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$first->id}/issue-check", ['check_no' => 'CHK-5', 'date_issued' => $this->day(0)])->assertOk();

        $second = $this->draftRequest();
        $this->routeTo($second, 'CASHIER');
        $this->postJson("/api/purchase-requests/{$second->id}/issue-check", ['check_no' => 'CHK-5', 'date_issued' => $this->day(0)])
            ->assertStatus(422)->assertJsonValidationErrors('check_no');
    }

    public function test_back_to_draft_needs_remarks_keeps_the_steps_and_routing_starts_again(): void
    {
        $request = $this->draftRequest();
        $this->routeTo($request, 'BUDGET');

        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/back-to-draft", ['remarks' => ' '])
            ->assertStatus(422)->assertJsonValidationErrors('reason');
        $this->postJson("/api/purchase-requests/{$request->id}/back-to-draft", ['remarks' => 'Budget asked for a second quotation.'])
            ->assertOk()
            ->assertJsonPath('routing.workflow_status', 'draft')
            ->assertJsonPath('routing.return_reason', 'Budget asked for a second quotation.');
        $this->assertSame(3, RoutingStep::count());
        $this->assertSame(0.0, app(ProjectFinancialService::class)->sourceBalance($this->project, $this->lineItem->id, 'funder')['in_routing']);

        // Editable again, then routed from the first office in a new round.
        $this->patchJson("/api/purchase-requests/{$request->id}", ['supplier' => 'Another supplier'])->assertOk();
        $response = $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))
            ->assertCreated()->assertJsonPath('routing.round', 2);
        $this->assertCount(1, $response->json('routing.steps'));
        $this->assertCount(3, $response->json('routing.history'));
    }

    public function test_a_refused_step_says_plainly_why_and_names_the_record(): void
    {
        $request = $this->draftRequest();
        $batch = $this->draftBatch();
        $error = fn ($response) => $response->assertStatus(422)->json('errors.workflow_status.0');

        // A draft: record the first office before the check.
        $this->assertSame('This purchase request is still a draft. Record the first office before entering the check.',
            $error($this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-1', 'date_issued' => $this->day(0)])));
        $this->assertSame('This payroll is still a draft. Record the first office before entering the check.',
            $error($this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-2', 'date_issued' => $this->day(0)])));
        $this->assertSame('This purchase request is already a draft.',
            $error($this->postJson("/api/purchase-requests/{$request->id}/back-to-draft", ['remarks' => 'Again'])));

        // Paid: nothing else can happen to it.
        $this->routeTo($request, 'CASHIER');
        $this->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-1', 'date_issued' => $this->day(0)])->assertOk();
        foreach ([
            ['issue-check', ['check_no' => 'CHK-3', 'date_issued' => $this->day(0)]],
            ['routing-steps', $this->step('OP')],
            ['back-to-draft', ['remarks' => 'Again']],
            ['cancel', ['reason' => 'No longer needed']],
        ] as [$action, $body]) {
            $this->assertSame('This purchase request has already been paid.', $error($this->postJson("/api/purchase-requests/{$request->id}/{$action}", $body)), $action);
        }
        $this->routeTo($batch, 'CASHIER');
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-2', 'date_issued' => $this->day(0)])->assertOk();
        $this->assertSame('This payroll has already been paid.',
            $error($this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-4', 'date_issued' => $this->day(0)])));

        // Cancelled.
        $other = $this->draftRequest();
        $this->postJson("/api/purchase-requests/{$other->id}/cancel", ['reason' => 'No longer needed'])->assertOk();
        $this->assertSame('This purchase request has been cancelled.', $error($this->postJson("/api/purchase-requests/{$other->id}/routing-steps", $this->step('OP'))));

        // No message is left in the old "cannot be X while it is Y" form.
        $this->assertStringNotContainsString('while it is', (string) file_get_contents(app_path('Services/Concerns/RunsWorkflow.php')));
    }

    public function test_a_paid_record_is_one_row_on_the_overview_and_tracking_and_its_expenses_stay_on_the_expenses_page(): void
    {
        $older = $this->expenseIn('verified', null, true, ['description' => 'Older expense without routing']);
        $waiting = $this->expenseIn('submitted', null, true, ['description' => 'Older expense waiting for its check']);
        $request = $this->draftRequest();
        $this->routeTo($request, 'CASHIER');
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-9', 'date_issued' => $this->day(0)])->assertOk();
        $batch = $this->draftBatch();
        $this->routeTo($batch, 'CASHIER');
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-10', 'date_issued' => $this->day(0)])->assertOk();
        $made = Expense::whereIn('source', [Expense::SOURCE_PURCHASE_REQUEST, Expense::SOURCE_PAYROLL])->pluck('id')->map(fn ($id) => 'expense-' . $id)->all();
        $this->assertCount(2, $made);

        $keys = fn (array $items) => array_column($items, 'key');
        $latest = $this->getJson("/api/projects/{$this->project->id}/assistant-overview")->assertOk()->json('submissions');
        $this->assertSame([], array_values(array_intersect($made, $keys($latest))));
        $this->assertContains('expense-' . $older->id, $keys($latest));
        $this->assertContains('expense-' . $waiting->id, $keys($latest));
        $paid = collect($latest)->firstWhere('key', 'purchase_request-' . $request->id);
        $this->assertSame('paid', $paid['workflow_status']);
        $this->assertNotNull(collect($latest)->firstWhere('key', 'payroll-' . $batch->id));

        // Every type at once (Tracking, any tab): no check-made expense.
        foreach (['waiting', 'completed', 'all'] as $tab) {
            $items = $this->getJson("/api/projects/{$this->project->id}/my-submissions?tab={$tab}")->assertOk()->json('items');
            $this->assertSame([], array_values(array_intersect($made, $keys($items))), $tab);
        }
        $this->assertSame(['expense-' . $waiting->id], $keys($this->getJson("/api/projects/{$this->project->id}/my-submissions?tab=waiting")->json('items')));

        // The Expenses and receipts page still lists every expense.
        $expenses = $keys($this->getJson("/api/projects/{$this->project->id}/my-submissions?tab=all&type=expense")->json('items'));
        foreach ([...$made, 'expense-' . $older->id, 'expense-' . $waiting->id] as $key) {
            $this->assertContains($key, $expenses);
        }
    }

    public function test_the_in_routing_kpi_counts_older_expenses_waiting_for_their_check_apart(): void
    {
        $this->expenseIn('submitted');
        $this->expenseIn('endorsed');
        $this->expenseIn('verified');
        $request = $this->draftRequest();
        $this->routeTo($request, 'BUDGET');

        $kpis = $this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/balancing")->assertOk()->json('kpis');
        $this->assertSame([1, 2], [$kpis['in_routing'], $kpis['awaiting_check']]);
        // Together they are the Research Assistant's Tracking count.
        $this->assertSame(3, $this->getJson("/api/projects/{$this->project->id}/assistant-overview")->json('kpis.waiting'));
    }

    public function test_after_the_check_the_timeline_keeps_every_office_with_its_date(): void
    {
        $request = $this->draftRequest();
        // Round 1 is sent back from OVCRED; round 2 goes all the way to the check.
        $this->routeTo($request, 'OVCRED');
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/back-to-draft", ['remarks' => 'Missing signature.'])->assertOk();
        $this->routeTo($request, 'CASHIER');

        $routing = $this->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-77', 'date_issued' => $this->day(0)])
            ->assertOk()->json('routing');

        $this->assertSame('paid', $routing['workflow_status']);
        $this->assertSame(self::PR_ROUTE, array_column($routing['steps'], 'office'));
        $this->assertSame([2, 2, 2, 2, 2], array_column($routing['steps'], 'round'));
        $this->assertSame([$this->day(5), $this->day(4), $this->day(3), $this->day(2), $this->day(1)], array_column($routing['steps'], 'received_at'));
        // Only the older round is earlier routing; nothing is next once paid.
        $this->assertSame(['OP', 'OVCRED'], array_column($routing['history'], 'office'));
        $this->assertNull($routing['next_office']);

        // The Research Assistant's panel shows the same timeline.
        $item = $this->getJson("/api/projects/{$this->project->id}/my-submissions/purchase_request/{$request->id}")->assertOk()->json('item');
        $this->assertSame(self::PR_ROUTE, array_column($item['routing']['steps'], 'office'));
    }

    public function test_a_cancelled_record_keeps_the_offices_of_its_last_round(): void
    {
        $request = $this->draftRequest();
        $this->routeTo($request, 'BUDGET');
        $routing = $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'No longer needed'])
            ->assertOk()->json('routing');

        $this->assertSame(['OP', 'OVCRED', 'BUDGET'], array_column($routing['steps'], 'office'));
        $this->assertSame([], $routing['history']);
        $this->assertNull($routing['next_office']);
    }

    public function test_only_the_research_assistant_who_made_it_cancels_with_a_reason(): void
    {
        $request = $this->draftRequest();
        $this->routeTo($request, 'OVCRED');
        $otherAssistant = $this->member('research-assistant');

        $this->actingAs($otherAssistant)->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'No longer needed'])->assertForbidden();
        $this->actingAs($this->projectLeader)->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'No longer needed'])->assertForbidden();
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => ''])->assertStatus(422);
        $this->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'No longer needed'])
            ->assertOk()->assertJsonPath('routing.workflow_status', 'cancelled');
        $this->assertSame('No longer needed', $request->fresh()->cancel_reason);
        $this->assertSame(0.0, app(ProjectFinancialService::class)->sourceBalance($this->project, $this->lineItem->id, 'funder')['in_routing']);
    }

    public function test_today_is_the_day_in_manila_for_office_steps_and_checks(): void
    {
        // 07:30 in Manila on Dec 18 is still 23:30 UTC on Dec 17.
        Carbon::setTestNow(Carbon::parse('2026-12-17 23:30:00', 'UTC'));
        $today = '2026-12-18';
        $tomorrow = '2026-12-19';
        $future = 'The date cannot be in the future.';

        // Recording an office step.
        $request = $this->draftRequest();
        $url = "/api/purchase-requests/{$request->id}/routing-steps";
        $this->actingAs($this->assistant)->postJson($url, ['office' => 'OP', 'received_at' => $tomorrow])
            ->assertStatus(422)->assertJsonPath('errors.received_at.0', $future);
        $this->postJson($url, ['office' => 'OP', 'received_at' => $today])->assertCreated();

        // Correcting the last step.
        $step = RoutingStep::where('received_at', $today)->sole();
        $this->patchJson("/api/routing-steps/{$step->id}", ['received_at' => $tomorrow])
            ->assertStatus(422)->assertJsonPath('errors.received_at.0', $future);
        $this->patchJson("/api/routing-steps/{$step->id}", ['received_at' => $today])->assertOk();

        // The check of a purchase request.
        $atCashier = $this->draftRequest();
        $this->routeTo($atCashier, 'CASHIER');
        $this->postJson("/api/purchase-requests/{$atCashier->id}/issue-check", ['check_no' => 'CHK-MNL-1', 'date_issued' => $tomorrow])
            ->assertStatus(422)->assertJsonPath('errors.date_issued.0', $future);
        $this->postJson("/api/purchase-requests/{$atCashier->id}/issue-check", ['check_no' => 'CHK-MNL-1', 'date_issued' => $today])
            ->assertOk()->assertJsonPath('routing.workflow_status', 'paid');

        // The check of a payroll.
        $batch = $this->draftBatch();
        $this->routeTo($batch, 'CASHIER');
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-MNL-2', 'date_issued' => $tomorrow])
            ->assertStatus(422)->assertJsonPath('errors.date_issued.0', $future);
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-MNL-2', 'date_issued' => $today])
            ->assertOk()->assertJsonPath('routing.workflow_status', 'paid');

        // "Enter check" on an older expense.
        $expense = $this->expenseIn('submitted');
        $this->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => 'CHK-MNL-3', 'date_issued' => $tomorrow])
            ->assertStatus(422)->assertJsonPath('errors.date_issued.0', $future);
        $this->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => 'CHK-MNL-3', 'date_issued' => $today])->assertOk();
    }

    public function test_the_last_step_can_be_corrected_or_taken_back_but_not_the_first(): void
    {
        $request = $this->draftRequest();
        $this->routeTo($request, 'OVCRED');
        [$op, $ovcred] = RoutingStep::orderBy('id')->get()->all();

        $this->actingAs($this->assistant)->patchJson("/api/routing-steps/{$op->id}", ['received_at' => $this->day(5)])->assertStatus(422);
        $this->patchJson("/api/routing-steps/{$ovcred->id}", ['received_at' => $this->day(2), 'remarks' => 'Date fixed'])->assertOk();
        $this->assertSame([$this->day(2), 'Date fixed'], [$ovcred->fresh()->received_at->toDateString(), $ovcred->fresh()->remarks]);
        $this->assertSame('step_corrected', AuditTrail::latest('id')->value('action'));

        $this->deleteJson("/api/routing-steps/{$ovcred->id}")->assertOk()->assertJsonPath('routing.current_office', 'OP');
        $this->assertSame('step_undone', AuditTrail::latest('id')->value('action'));
        $this->deleteJson("/api/routing-steps/{$op->id}")->assertStatus(422);
        $this->actingAs($this->projectLeader)->patchJson("/api/routing-steps/{$op->id}", ['received_at' => $this->day(1)])->assertForbidden();
        $this->actingAs($this->outsider)->deleteJson("/api/routing-steps/{$op->id}")->assertForbidden();
    }

    // ------------------------------------------------------------ payroll

    public function test_a_payroll_check_makes_one_expense_per_ps_line_item_at_gross_and_counts_once(): void
    {
        $batch = $this->draftBatch();
        $gross = round((float) $batch->rows()->sum('gross_pay'), 2);
        $finance = app(ProjectFinancialService::class);

        $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/routing-steps", $this->step('OP'))->assertStatus(422);
        $this->routeTo($batch, 'CASHIER');
        $this->assertSame($gross, $finance->sourceBalance($this->project, $this->ps->id, 'funder')['in_routing']);
        $this->assertSame('routing', Payroll::where('payroll_batch_id', $batch->id)->value('workflow_status'));

        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'PAY-CHK-1', 'date_issued' => $this->day(0)])
            ->assertOk()->assertJsonPath('routing.workflow_status', 'paid');

        $expense = Expense::where('payroll_batch_id', $batch->id)->sole();
        $this->assertSame(['payroll', $this->ps->id, $gross, 'PAY-CHK-1', 'funder'], [$expense->source, (int) $expense->lib_category_id, (float) $expense->amount, $expense->check_no, $expense->funding_source]);
        $this->assertSame(['paid', 'released'], [Payroll::where('payroll_batch_id', $batch->id)->value('workflow_status'), Payroll::where('payroll_batch_id', $batch->id)->value('status')]);

        // Counted once: as the expense, not again through the rows.
        $this->assertSame($gross, $finance->spent($this->project));
        $this->assertSame($gross, $finance->financials($this->project)['spent_payroll']);
        $this->assertSame(0.0, $finance->financials($this->project)['spent_expenses']);
        $row = $finance->sourceBalance($this->project, $this->ps->id, 'funder');
        $this->assertSame([$gross, $gross, 0.0], [$row['spent'], $row['spent_payroll'], $row['in_routing']]);
    }

    public function test_a_cancelled_payroll_frees_its_months(): void
    {
        $batch = $this->draftBatch();
        $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/cancel", ['reason' => 'Wrong months'])->assertOk();
        $this->assertSame('cancelled', $batch->fresh()->workflow_status);

        // The same first month again: the cancelled batch is used again, as a draft.
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-10', 'to' => '2026-10', 'lib_category_id' => $this->ps->id])->assertCreated();
        $this->assertSame(['draft', null], [$batch->fresh()->workflow_status, $batch->fresh()->period_end_month]);
        $this->assertSame('reopened', AuditTrail::where('model_type', 'PayrollBatch')->latest('id')->value('action'));
    }

    // ------------------------------------------------------------ lists

    public function test_the_list_of_disbursements_shows_old_and_new_records_with_filters(): void
    {
        $this->expenseIn('verified', null, true, ['expense_date' => '2026-02-10', 'payee' => 'Old supplier', 'description' => 'Older verified expense', 'amount' => 1000]);
        $request = $this->draftRequest();
        $this->routeTo($request, 'CASHIER');
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-100', 'date_issued' => $this->day(0)])->assertOk();
        $batch = $this->draftBatch();
        $this->routeTo($batch, 'CASHIER');
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-101', 'date_issued' => $this->day(0)])->assertOk();

        $url = "/api/projects/{$this->project->id}/disbursements";
        $all = $this->actingAs($this->projectLeader)->getJson($url)->assertOk();
        $this->assertSame(3, $all->json('meta.count'));
        $old = collect($all->json('disbursements'))->firstWhere('payee', 'Old supplier');
        $this->assertSame([null, '2026-02-10', 'Older verified expense'], [$old['check_no'], $old['date'], $old['purpose']]);
        $pr = collect($all->json('disbursements'))->firstWhere('check_no', 'CHK-100');
        $this->assertSame([$this->assistant->name, 'Supplies', 4500], [$pr['prepared_by'], $pr['line_item'], $pr['amount']]);
        $payroll = collect($all->json('disbursements'))->firstWhere('check_no', 'CHK-101');
        $this->assertSame([$this->assistant->name], $payroll['people']);

        // Filters: calendar quarter / month / year by date issued (expense date for older records).
        $this->getJson("{$url}?year=2026&quarter=1")->assertOk()->assertJsonPath('meta.count', 1);
        $this->getJson("{$url}?year=2026&month=2")->assertOk()->assertJsonPath('meta.count', 1);
        $this->getJson("{$url}?year=2025")->assertOk()->assertJsonPath('meta.count', 0);
        $this->getJson("{$url}?month=2&quarter=1")->assertStatus(422);
        $this->getJson("{$url}?line_item={$this->ps->id}")->assertOk()->assertJsonPath('meta.count', 1);

        // A Researcher sees payroll as a total only; Finance/Admin and the Program Leader see the names.
        $researcher = collect($this->actingAs($this->researcher)->getJson($url)->assertOk()->json('disbursements'))->firstWhere('check_no', 'CHK-101');
        $this->assertArrayNotHasKey('people', $researcher);
        foreach ([$this->finance, $this->programLeader] as $user) {
            $row = collect($this->actingAs($user)->getJson($url)->assertOk()->json('disbursements'))->firstWhere('check_no', 'CHK-101');
            $this->assertSame([$this->assistant->name], $row['people']);
        }
        $this->actingAs($this->outsider)->getJson($url)->assertForbidden();
    }

    public function test_each_filter_gives_its_own_rows_and_total_and_only_spent_records_are_listed(): void
    {
        // One verified expense per quarter of 2026 and one in December 2025, dated by the check.
        $dated = [
            ['2025-12-30', 100], ['2026-01-15', 1000.25], ['2026-03-31', 2000], ['2026-04-01', 4000],
            ['2026-08-20', 8000], ['2026-12-01', 16000.5],
        ];
        foreach ($dated as $i => [$date, $amount]) {
            $this->expenseIn('verified', null, true, ['expense_date' => '2025-11-01', 'date_issued' => $date, 'check_no' => "CHK-{$i}", 'amount' => $amount]);
        }
        // Not spent: archived, and older expenses still waiting for their check.
        $this->expenseIn('archived', null, true, ['expense_date' => '2026-02-01', 'amount' => 777]);
        $waiting = $this->expenseIn('submitted', null, true, ['expense_date' => '2026-02-01', 'amount' => 333]);

        $url = "/api/projects/{$this->project->id}/disbursements";
        $this->actingAs($this->projectLeader);
        $sum = fn (array $query) => [$this->getJson($url . '?' . http_build_query($query))->assertOk()->json('meta.count'), $this->getJson($url . '?' . http_build_query($query))->json('meta.amount')];

        $all = $this->getJson($url)->assertOk();
        $this->assertSame([6, 31100.75], [$all->json('meta.count'), $all->json('meta.amount')]);
        $this->assertSame([2026, 2025], $all->json('meta.years'));
        // Newest first, and the list total is what Spent adds up.
        $this->assertSame(['2026-12-01', '2025-12-30'], [$all->json('disbursements.0.date'), $all->json('disbursements.5.date')]);
        $this->assertEquals(app(\App\Services\ProjectFinancialService::class)->spent($this->project), $all->json('meta.amount'));

        $this->assertSame([1, 100], $sum(['year' => 2025]));
        $this->assertSame([5, 31000.75], $sum(['year' => 2026]));
        $this->assertSame([2, 3000.25], $sum(['year' => 2026, 'quarter' => 1]));
        $this->assertSame([1, 4000], $sum(['year' => 2026, 'quarter' => 2]));
        $this->assertSame([1, 8000], $sum(['year' => 2026, 'quarter' => 3]));
        $this->assertSame([1, 16000.5], $sum(['year' => 2026, 'quarter' => 4]));
        $this->assertSame([1, 2000], $sum(['year' => 2026, 'month' => 3]));
        $this->assertSame([0, 0], $sum(['year' => 2026, 'month' => 2]));
        // A quarter across years: Q4 of every year.
        $this->assertSame([2, 16100.5], $sum(['quarter' => 4]));
        foreach ([['year' => 1999], ['month' => 13], ['quarter' => 5], ['month' => 1, 'quarter' => 1]] as $bad) {
            $this->getJson($url . '?' . http_build_query($bad))->assertStatus(422);
        }

        // Its check entered, the waiting expense is listed (dated by the check).
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$waiting->id}/enter-check", ['check_no' => 'CHK-OLD', 'date_issued' => '2026-02-05'])->assertOk();
        $this->assertSame([1, 333], $sum(['year' => 2026, 'month' => 2]));
    }

    public function test_payroll_names_are_shown_to_the_leader_finance_assistant_and_program_leader_only(): void
    {
        $batch = $this->draftBatch();
        $this->routeTo($batch, 'CASHIER');
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-PAY', 'date_issued' => $this->day(0)])->assertOk();
        $url = "/api/projects/{$this->project->id}/disbursements";

        foreach ([$this->projectLeader, $this->finance, $this->assistant, $this->programLeader] as $user) {
            $list = $this->actingAs($user)->getJson($url)->assertOk();
            $this->assertTrue($list->json('meta.shows_people'), $user->name);
            $this->assertSame([$this->assistant->name], $list->json('disbursements.0.people'));
            $this->assertSame($batch->id, $list->json('disbursements.0.payroll_batch_id'));
        }

        // The Researcher: one combined amount, no names of the people paid
        // (the paid Research Assistant also prepared it: "Prepared by" stays).
        $list = $this->actingAs($this->researcher)->getJson($url)->assertOk();
        $this->assertFalse($list->json('meta.shows_people'));
        $row = $list->json('disbursements.0');
        $this->assertArrayNotHasKey('people', $row);
        // The batch's sequential reference (PAY-<year>-001), not its pay month.
        $this->assertSame([$list->json('meta.amount'), 'Personnel per payroll ' . $batch->fresh()->reference()], [$row['amount'], $row['payee']]);
        $this->assertSame('PAY-2026-001', $batch->fresh()->reference());
        $this->assertStringNotContainsString($this->assistant->name, json_encode(array_diff_key($row, ['prepared_by' => true])));
    }

    public function test_the_routing_list_shows_where_each_document_is(): void
    {
        $request = $this->draftRequest();
        $this->routeTo($request, 'BUDGET');
        $batch = $this->draftBatch();
        $this->routeTo($batch, 'OVCRED');

        $rows = collect($this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/routing")->assertOk()->json('routing'));
        $this->assertSame(['BUDGET', 'OVCRED'], [$rows->firstWhere('kind', 'purchase_request')['current_office'], $rows->firstWhere('kind', 'payroll')['current_office']]);
        $this->assertCount(3, $rows->firstWhere('kind', 'purchase_request')['steps']);
        // Since when the current office has it (the date it received the record; routeTo puts the offices a day apart).
        $this->assertSame([$this->day(3), $this->day(4)], [
            $rows->firstWhere('kind', 'purchase_request')['current_received_at'],
            $rows->firstWhere('kind', 'payroll')['current_received_at'],
        ]);
        $this->actingAs($this->finance)->getJson("/api/projects/{$this->project->id}/routing")->assertOk();
        $this->actingAs($this->researcher)->getJson("/api/projects/{$this->project->id}/routing")->assertForbidden();
    }

    public function test_receipt_compliance_counts_a_purchase_request_document_and_leaves_payroll_out(): void
    {
        $request = $this->draftRequest();
        $this->routeTo($request, 'CASHIER');
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-200', 'date_issued' => $this->day(0)])->assertOk();
        $batch = $this->draftBatch();
        $this->routeTo($batch, 'CASHIER');
        $this->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-201', 'date_issued' => $this->day(0)])->assertOk();

        $finance = app(ProjectFinancialService::class);
        $metrics = $finance->financials($this->project);
        $this->assertSame([1, 1, 100.0], [$metrics['verified_count'], $metrics['receipts_count'], $metrics['receipt_compliance_pct']]);
        $this->assertSame([1, 0], [$finance->compliance($this->project)['verified'], $finance->compliance($this->project)['missing_receipt']]);
        $this->assertSame(0, ProjectFinancialService::missingReceipt($this->project->expenses())->count());
    }

    // ------------------------------------------------------------ helpers

    /**
     * A draft purchase request by the Research Assistant with items
     * [lineItemId, quantity, unitCost] and (by default) a quotation.
     */
    private function draftRequest(?array $items = null, bool $withQuotation = true): PurchaseRequest
    {
        $items ??= [[$this->lineItem->id, 3, 1500]];

        return AuditLogger::muted(function () use ($items, $withQuotation) {
            $total = array_sum(array_map(fn ($i) => $i[1] * $i[2], $items));
            $request = PurchaseRequest::create([
                'project_id' => $this->project->id,
                'requested_by' => $this->assistant->id,
                'lib_category_id' => $items[0][0],
                'description' => 'Laboratory glassware set',
                'supplier' => 'Iligan Lab Supply',
                'quantity' => array_sum(array_column($items, 1)),
                'estimated_amount' => $total,
                'workflow_status' => 'draft',
            ]);
            foreach ($items as $index => [$line, $quantity, $cost]) {
                PurchaseRequestItem::create([
                    'purchase_request_id' => $request->id, 'lib_category_id' => $line, 'funding_source' => 'funder',
                    'quantity' => $quantity, 'unit' => 'pc', 'description' => 'Item ' . ($index + 1),
                    'unit_cost' => $cost, 'estimated_cost' => $quantity * $cost, 'sort_order' => $index,
                ]);
            }
            if ($withQuotation) {
                $request->documents()->create([
                    'uploaded_by' => $this->assistant->id, 'document_type' => 'quotation', 'file_name' => 'quote.pdf',
                    'file_path' => 'documents/purchase-requests/' . $request->id . '/quote.pdf', 'disk' => 'local',
                    'size' => 1024, 'mime' => 'application/pdf', 'uploaded_at' => now(),
                ]);
            }

            return $request->fresh();
        });
    }

    /** A draft October 2026 payroll for the Research Assistant (₱10,000 a month). */
    private function draftBatch(): PayrollBatch
    {
        $this->setHonorarium($this->assistant, 10000);
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-10', 'to' => '2026-10', 'lib_category_id' => $this->ps->id])
            ->assertCreated();

        return PayrollBatch::where('project_id', $this->project->id)->where('workflow_status', 'draft')->latest('id')->firstOrFail();
    }

    /** Record every office up to and including $office, a day apart. */
    private function routeTo(PurchaseRequest|PayrollBatch $record, string $office): void
    {
        $route = $record instanceof PurchaseRequest ? self::PR_ROUTE : self::PAYROLL_ROUTE;
        $url = ($record instanceof PurchaseRequest ? '/api/purchase-requests/' : '/api/payroll-batches/') . $record->id . '/routing-steps';
        $days = count($route);
        foreach ($route as $index => $step) {
            $this->actingAs($this->assistant)->postJson($url, $this->step($step, $days - $index))->assertSuccessful();
            if ($step === $office) {
                return;
            }
        }
    }

    private function step(string $office, int $daysAgo = 3, ?string $remarks = null): array
    {
        return array_filter(['office' => $office, 'received_at' => $this->day($daysAgo), 'remarks' => $remarks]);
    }

    private function day(int $daysAgo): string
    {
        return now()->subDays($daysAgo)->toDateString();
    }

    private function setAllocation(LibCategory $item, float $amount): void
    {
        AuditLogger::muted(fn () => $item->update(['allocated_amount' => $amount, 'funder_amount' => $amount, 'implementing_agency_amount' => 0]));
    }

    /** @param array<int, User> $users */
    private function assertNotifiedOnly(string $event, int $requestId, array $users): void
    {
        $rows = DB::table('notifications')->get()->map(fn ($n) => [(int) $n->notifiable_id, json_decode($n->data, true)])
            ->filter(fn ($n) => ($n[1]['event'] ?? null) === $event && (int) ($n[1]['purchase_request_id'] ?? 0) === $requestId);
        $this->assertEqualsCanonicalizing(array_map(fn (User $u) => $u->id, $users), $rows->pluck(0)->all());
    }
}

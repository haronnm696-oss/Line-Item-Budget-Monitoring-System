<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\Expense;
use App\Models\User;
use App\Services\ProjectFinancialService;
use App\Services\RoutingConversionService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Manual expenses are gone: no route records, edits, submits, approves,
 * returns, verifies or rejects an expense any more (new spending comes from
 * the check of a purchase request or payroll). What is left: the read-only
 * list, a receipt upload on an older expense, and "Enter check" on an older
 * expense that was submitted or approved before routing.
 */
class ExpenseWorkflowTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
    }

    public function test_no_manual_expense_route_is_left(): void
    {
        $expense = $this->expenseIn('draft');
        $project = $this->project->id;

        // Record: the list URL answers GET only.
        $this->actingAs($this->assistant)->postJson("/api/projects/{$project}/expenses", $this->expensePayload())->assertStatus(405);
        $this->actingAs($this->projectLeader)->postJson("/api/projects/{$project}/expenses", $this->expensePayload())->assertStatus(405);

        // Show, edit, delete and every workflow step.
        foreach ([
            ['getJson', "/api/expenses/{$expense->id}"],
            ['putJson', "/api/expenses/{$expense->id}"],
            ['deleteJson', "/api/expenses/{$expense->id}"],
            ['postJson', "/api/expenses/{$expense->id}/submit"],
            ['postJson', "/api/expenses/{$expense->id}/endorse"],
            ['postJson', "/api/expenses/{$expense->id}/return"],
            ['postJson', "/api/expenses/{$expense->id}/verify"],
            ['postJson', "/api/expenses/{$expense->id}/reject"],
        ] as [$method, $url]) {
            $status = $this->actingAs($this->finance)->{$method}($url)->status();
            $this->assertContains($status, [404, 405], "{$method} {$url} answers {$status}");
        }

        // The review and verification queues and the Finance badge.
        foreach ([
            "/api/projects/{$project}/review-queue",
            "/api/projects/{$project}/review-queue/expense/{$expense->id}",
            "/api/projects/{$project}/verification-queue",
            "/api/projects/{$project}/verification-queue/expense/{$expense->id}",
            "/api/projects/{$project}/finance-badges",
        ] as $url) {
            $status = $this->actingAs($this->finance)->getJson($url)->status();
            $this->assertContains($status, [404, 405], "{$url} answers {$status}");
        }

        $this->assertSame(1, Expense::count());
        $this->assertSame('draft', $expense->fresh()->workflow_status);
    }

    public function test_the_list_is_read_only_and_project_scoped(): void
    {
        $this->expenseIn('verified');
        $this->expenseIn('archived');

        $this->actingAs($this->researcher)->getJson("/api/projects/{$this->project->id}/expenses")
            ->assertOk()
            ->assertJsonCount(2, 'expenses');
        $this->actingAs($this->researcher)->getJson("/api/projects/{$this->project->id}/expenses?workflow_status=archived")
            ->assertOk()
            ->assertJsonCount(1, 'expenses')
            ->assertJsonPath('expenses.0.workflow_label', 'Archived');
        $this->actingAs($this->outsider)->getJson("/api/projects/{$this->project->id}/expenses")->assertForbidden();
    }

    public function test_enter_check_on_an_older_submitted_or_approved_expense(): void
    {
        foreach (['submitted', 'endorsed'] as $state) {
            $expense = $this->expenseIn($state, null, true, ['amount' => 700]);
            $spentBefore = $this->spent();
            $audit = AuditTrail::count();

            $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", [
                'check_no' => ' 0001234 ',
                'date_issued' => '2026-11-20',
            ])
                ->assertOk()
                ->assertJsonPath('expense.workflow_status', 'verified')
                ->assertJsonPath('expense.status', 'verified')
                ->assertJsonPath('expense.check_no', '0001234')
                ->assertJsonPath('expense.date_issued', '2026-11-20');

            $fresh = $expense->fresh();
            $this->assertSame($this->assistant->id, (int) $fresh->verified_by);
            $this->assertNotNull($fresh->verified_at);
            $this->assertEqualsWithDelta($spentBefore + 700, $this->spent(), 0.001, "{$state}: counted as spent");

            $this->assertSame($audit + 1, AuditTrail::count(), "{$state}: one audit entry");
            $entry = AuditTrail::query()->latest('id')->firstOrFail();
            $this->assertSame('check_issued', $entry->action);
            $this->assertSame($expense->id, (int) $entry->model_id);

            foreach ([$this->projectLeader, $this->finance, $this->finance2] as $user) {
                $this->assertNotifiedOnce($user, 'check_issued', $expense->id);
            }
            $user = $this->assistant->fresh();
            $this->assertSame(0, $user->notifications()->get()->filter(fn ($n) => ($n->data['expense_id'] ?? null) === $expense->id)->count(), 'the actor is not told');
        }
    }

    public function test_enter_check_rules(): void
    {
        $expense = $this->expenseIn('submitted');
        $url = "/api/expenses/{$expense->id}/enter-check";
        $body = ['check_no' => '55', 'date_issued' => '2026-11-20'];

        // Only a Research Assistant of the project.
        foreach ([$this->projectLeader, $this->finance, $this->researcher, $this->programLeader] as $user) {
            $this->actingAs($user)->postJson($url, $body)->assertForbidden();
        }
        $this->actingAs($this->outsider)->postJson($url, $body)->assertForbidden();

        // Both fields; dates within 2000–2100.
        $this->actingAs($this->assistant)->postJson($url, [])->assertStatus(422)->assertJsonValidationErrors(['check_no', 'date_issued']);
        $this->actingAs($this->assistant)->postJson($url, ['check_no' => '55', 'date_issued' => '1999-12-31'])->assertStatus(422)->assertJsonValidationErrors(['date_issued']);
        $this->assertSame('submitted', $expense->fresh()->workflow_status);

        // Only an expense waiting for its check.
        foreach (['draft', 'returned', 'verified', 'archived'] as $state) {
            $other = $this->expenseIn($state);
            $this->actingAs($this->assistant)->postJson("/api/expenses/{$other->id}/enter-check", $body)->assertStatus(422);
            $this->assertSame($state, $other->fresh()->workflow_status);
        }
    }

    public function test_enter_check_refuses_a_future_date_issued(): void
    {
        $expense = $this->expenseIn('submitted', null, true, ['amount' => 700]);
        $spentBefore = $this->spent();
        $tomorrow = now('Asia/Manila')->addDay()->toDateString();

        foreach ([$tomorrow, '2027-01-30'] as $date) {
            $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '91', 'date_issued' => $date])
                ->assertStatus(422)
                ->assertJsonPath('errors.date_issued.0', 'The date cannot be in the future.');
        }

        $this->assertSame('submitted', $expense->fresh()->workflow_status);
        $this->assertNull($expense->fresh()->check_no);
        $this->assertEqualsWithDelta($spentBefore, $this->spent(), 0.001, 'not counted as spent');

        // Today in Asia/Manila is accepted.
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '91', 'date_issued' => now('Asia/Manila')->toDateString()])
            ->assertOk()
            ->assertJsonPath('expense.workflow_status', 'verified');
    }

    public function test_enter_check_refuses_a_date_issued_before_the_expense_date(): void
    {
        $expense = $this->expenseIn('endorsed', null, true, ['amount' => 700, 'expense_date' => '2026-11-10']);
        $spentBefore = $this->spent();

        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '92', 'date_issued' => '2026-11-09'])
            ->assertStatus(422)
            ->assertJsonPath('errors.date_issued.0', 'The date issued cannot be before the expense date (Nov 10, 2026).');
        $this->assertSame('endorsed', $expense->fresh()->workflow_status);
        $this->assertEqualsWithDelta($spentBefore, $this->spent(), 0.001, 'not counted as spent');

        // The same day as the expense is accepted.
        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '92', 'date_issued' => '2026-11-10'])
            ->assertOk()
            ->assertJsonPath('expense.workflow_status', 'verified');
    }

    public function test_enter_check_closes_a_pending_escalation(): void
    {
        $expense = $this->expenseIn('endorsed');
        $approval = ApprovalRequest::create([
            'project_id' => $this->project->id,
            'requested_by' => $this->finance->id,
            'type' => 'expense',
            'title' => 'Verify expense',
            'justification' => 'No other Finance/Admin on the project.',
            'amount' => $expense->amount,
            'status' => 'pending',
            'payload' => ['expense_id' => $expense->id],
        ]);
        $expense->forceFill(['approval_request_id' => $approval->id])->save();

        $this->actingAs($this->assistant)->postJson("/api/expenses/{$expense->id}/enter-check", ['check_no' => '77', 'date_issued' => '2026-11-21'])->assertOk();

        $approval->refresh();
        $this->assertFalse($approval->isPending());
        $this->assertSame(RoutingConversionService::EXPENSE_CLOSED_NOTE, $approval->review_notes);
        $status = $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$approval->id}/decision", ['decision' => 'approved'])->status();
        $this->assertContains($status, [409, 422]);
        $this->assertSame('verified', $expense->fresh()->workflow_status);
    }

    public function test_an_older_expense_still_takes_a_late_receipt(): void
    {
        $expense = $this->expenseIn('verified', null, false);

        $this->actingAs($this->assistant)->post("/api/expenses/{$expense->id}/documents", [
            'document_type' => 'receipt',
            'file' => $this->uniqueUpload('receipt.pdf'),
        ], ['Accept' => 'application/json'])->assertCreated();

        $this->assertSame(1, $expense->receipts()->count());
        $this->assertSame(1, $this->finance->notifications()->get()->filter(fn ($n) => ($n->data['event'] ?? null) === 'late_receipt')->count());
        $link = $this->finance->notifications()->first()->data['link'];
        $this->assertSame("/disbursements?project={$this->project->id}", $link);
    }

    private function spent(): float
    {
        return app(ProjectFinancialService::class)->spent($this->project->fresh());
    }

    private function assertNotifiedOnce(User $user, string $event, int $expenseId): void
    {
        $rows = $user->notifications()->get()->filter(fn ($n) => ($n->data['event'] ?? null) === $event && ($n->data['expense_id'] ?? null) === $expenseId);
        $this->assertCount(1, $rows, "{$user->name} gets one {$event} notification");
        $this->assertSame("/disbursements?project={$this->project->id}", $rows->first()->data['link']);
    }
}

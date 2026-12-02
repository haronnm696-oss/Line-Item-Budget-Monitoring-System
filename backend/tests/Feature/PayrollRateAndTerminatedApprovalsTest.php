<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Models\User;
use App\Services\AuditLogger;
use App\Services\ExpenseWorkflowService;
use App\Services\PayrollService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Part A: a payroll row's honorarium always comes from the Special Order
 * (personnel record); only its PS line item can be edited, and a draft /
 * returned batch whose amounts differ from the Special Order must be
 * recomputed before it is submitted.
 *
 * Part B: once a project is terminated, spending submitted before may still
 * be approved / verified when it is dated up to the termination date;
 * returning or rejecting is always allowed. Purchase requests cannot be
 * approved once the project is For closeout or Terminated.
 */
class PayrollRateAndTerminatedApprovalsTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private const TERMINATED_ON = '2026-11-15';
    private const AFTER_TERMINATION = 'This project was terminated on Nov 15, 2026; spending dated after that cannot be approved or verified.';
    private const SPECIAL_ORDER = 'The honorarium comes from the Special Order. Ask the Program Leader to correct the personnel record, then recompute the payroll.';

    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
        ]));
    }

    // ------------------------------------------------------------ Part A: honorarium from the Special Order

    public function test_the_honorarium_cannot_be_edited_only_the_line_item(): void
    {
        $this->setHonorarium($this->researcher, 30000);
        $batch = $this->createBatch('2026-11');
        $row = Payroll::where('payroll_batch_id', $batch->id)->sole();
        $otherPs = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Honoraria of consultants', 'allocated_amount' => 900000,
        ]));

        // basic_rate is refused, alone or with a line item, by either encoder.
        foreach ([$this->assistant, $this->finance] as $encoder) {
            $this->actingAs($encoder)->patchJson("/api/payroll/{$row->id}", ['basic_rate' => 45000])
                ->assertStatus(422)->assertJsonPath('errors.basic_rate.0', self::SPECIAL_ORDER);
            $this->patchJson("/api/payroll/{$row->id}", ['basic_rate' => '45,000.00', 'lib_category_id' => $otherPs->id])
                ->assertStatus(422)->assertJsonPath('errors.basic_rate.0', self::SPECIAL_ORDER);
        }
        $this->assertSame(30000.0, (float) $row->fresh()->gross_pay);
        $this->assertSame((int) $this->ps->id, (int) $row->fresh()->lib_category_id);

        // The PS line item alone passes; the amount stays the Special Order's.
        $this->actingAs($this->assistant)->patchJson("/api/payroll/{$row->id}", ['lib_category_id' => $otherPs->id])
            ->assertOk()->assertJsonPath('payroll.gross', 30000);
        $this->assertSame((int) $otherPs->id, (int) $row->fresh()->lib_category_id);
        $this->assertSame(30000.0, (float) $row->fresh()->basic_rate);
    }

    public function test_a_draft_whose_gross_differs_from_the_special_order_must_be_recomputed(): void
    {
        $this->setHonorarium($this->researcher, 30000);
        $batch = $this->createBatch('2026-11');
        $row = Payroll::where('payroll_batch_id', $batch->id)->sole();

        // An older row changed by hand (before the honorarium was locked).
        AuditLogger::muted(fn () => $row->update([
            'basic_rate' => 45000, 'gross_pay' => 45000, 'net_pay' => 45000,
            'computation' => [['honorarium' => 45000, 'months' => 1]],
        ]));

        $this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/payroll?month=2026-11")
            ->assertOk()
            ->assertJsonPath('batch.needs_recompute', true)
            ->assertJsonPath('batch.needs_recompute_message', PayrollService::NEEDS_RECOMPUTE_SPECIAL_ORDER);
        $this->postJson("/api/payroll-batches/{$batch->id}/submit")
            ->assertStatus(422)->assertJsonPath('errors.rows.0', PayrollService::NEEDS_RECOMPUTE_SPECIAL_ORDER);
        $this->assertSame('draft', $batch->fresh()->workflow_status);

        // Recompute brings it back to the Special Order; then it can be submitted.
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => '2026-11'])
            ->assertOk()
            ->assertJsonPath('batch.needs_recompute', false)
            ->assertJsonPath('batch.needs_recompute_message', null);
        $this->assertSame(30000.0, (float) $row->fresh()->gross_pay);
        $this->postJson("/api/payroll-batches/{$batch->id}/submit")->assertOk();
    }

    public function test_a_corrected_special_order_flags_drafts_but_never_submitted_batches(): void
    {
        $this->setHonorarium($this->researcher, 30000);
        $draft = $this->createBatch('2026-11');
        $submitted = $this->createBatch('2026-10');
        $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$submitted->id}/submit")->assertOk();

        // The Program Leader corrects the personnel record.
        $this->setHonorarium($this->researcher, 32000);
        $service = app(PayrollService::class);

        $this->assertTrue($service->needsRecompute($draft->fresh()));
        $this->assertFalse($service->needsRecompute($submitted->fresh()));
        $this->assertSame(30000.0, (float) Payroll::where('payroll_batch_id', $submitted->id)->value('gross_pay'));

        // Within the 0.005 tolerance: not flagged.
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => '2026-11'])->assertOk();
        $row = Payroll::where('payroll_batch_id', $draft->id)->sole();
        AuditLogger::muted(fn () => Payroll::whereKey($row->id)->update(['gross_pay' => 32000.004]));
        $this->assertFalse($service->needsRecompute($draft->fresh()));
    }

    // ------------------------------------------------------------ Part B: expenses after termination

    public function test_expenses_dated_up_to_the_termination_can_be_approved_and_verified(): void
    {
        $onTime = $this->expenseIn('submitted', null, true, ['expense_date' => self::TERMINATED_ON]);
        $late = $this->expenseIn('submitted', null, true, ['expense_date' => '2026-11-16']);
        $this->terminate();

        // Project Leader: approve on time, refuse late, return late.
        $this->actingAs($this->projectLeader)->postJson("/api/expenses/{$onTime->id}/endorse")->assertOk();
        $this->postJson("/api/expenses/{$late->id}/endorse")
            ->assertStatus(422)->assertJsonPath('errors.expense_date.0', self::AFTER_TERMINATION);
        $this->assertSame('submitted', $late->fresh()->workflow_status);
        $this->postJson("/api/expenses/{$late->id}/return", ['reason' => 'Dated after the termination.'])->assertOk();
        $this->assertSame('returned', $late->fresh()->workflow_status);

        // Finance/Admin: verify on time, refuse late, reject late.
        $this->actingAs($this->finance)->postJson("/api/expenses/{$onTime->id}/verify")->assertOk();
        $this->assertSame('verified', $onTime->fresh()->workflow_status);

        $lateApproved = $this->expenseIn('endorsed', null, true, [
            'expense_date' => '2026-11-20', 'pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now(),
        ]);
        $this->postJson("/api/expenses/{$lateApproved->id}/verify")
            ->assertStatus(422)->assertJsonPath('errors.expense_date.0', self::AFTER_TERMINATION);
        $this->postJson("/api/expenses/{$lateApproved->id}/reject", ['reason' => 'Dated after the termination.'])->assertOk();
        $this->assertSame('returned', $lateApproved->fresh()->workflow_status);
    }

    public function test_an_escalated_expense_follows_the_same_rule_for_the_program_leader(): void
    {
        $onTime = $this->escalatedExpense('2026-11-01');
        $late = $this->escalatedExpense('2026-12-01');
        $this->terminate();

        $this->actingAs($this->programLeader)
            ->postJson("/api/program/approvals/{$late->approval_request_id}/decision", ['decision' => 'approved'])
            ->assertStatus(422)->assertJsonPath('errors.expense_date.0', self::AFTER_TERMINATION);
        $this->assertSame('endorsed', $late->fresh()->workflow_status);
        $this->assertSame('pending', ApprovalRequest::find($late->approval_request_id)->status);

        $this->postJson("/api/program/approvals/{$onTime->approval_request_id}/decision", ['decision' => 'approved'])->assertOk();
        $this->assertSame('verified', $onTime->fresh()->workflow_status);

        $this->postJson("/api/program/approvals/{$late->approval_request_id}/decision", ['decision' => 'rejected', 'remarks' => 'Dated after the termination.'])->assertOk();
        $this->assertSame('returned', $late->fresh()->workflow_status);
    }

    public function test_after_termination_the_expense_date_must_be_up_to_the_termination_date(): void
    {
        $returned = $this->expenseIn('returned', null, true, ['expense_date' => '2026-11-10']);
        $this->terminate();

        $this->actingAs($this->assistant)->patchJson("/api/expenses/{$returned->id}", ['expense_date' => '2026-11-20'])
            ->assertStatus(422)
            ->assertJsonPath('errors.expense_date.0', 'The date must be within the project period (Jan 1, 2026 to Nov 15, 2026).');
        $this->patchJson("/api/expenses/{$returned->id}", ['expense_date' => self::TERMINATED_ON])->assertOk();
    }

    // ------------------------------------------------------------ Part B: payroll after termination

    public function test_payroll_up_to_the_termination_month_can_be_approved_and_later_months_cannot(): void
    {
        $this->setHonorarium($this->researcher, 30000);
        // November is the termination month (terminated Nov 15): still allowed.
        $november = $this->createBatch('2026-11');
        $septemberToOctober = $this->createBatch('2026-09', '2026-10');
        $december = $this->createBatch('2026-12');
        foreach ([$november, $septemberToOctober, $december] as $batch) {
            $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/submit")->assertOk();
        }
        $this->terminate();

        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$november->id}/endorse")->assertOk();
        $this->postJson("/api/payroll-batches/{$septemberToOctober->id}/endorse")->assertOk();
        $this->postJson("/api/payroll-batches/{$december->id}/endorse")
            ->assertStatus(422)->assertJsonPath('errors.period.0', self::AFTER_TERMINATION);
        $this->assertSame('submitted', $december->fresh()->workflow_status);
        $this->postJson("/api/payroll-batches/{$december->id}/return", ['reason' => 'Paid after the termination.'])->assertOk();
        $this->assertSame('returned', $december->fresh()->workflow_status);

        $this->actingAs($this->finance)->postJson("/api/payroll-batches/{$november->id}/verify")->assertOk();
        $this->assertSame('verified', $november->fresh()->workflow_status);
    }

    public function test_a_payroll_batch_reaching_past_the_termination_month_cannot_be_approved_or_verified(): void
    {
        $this->setHonorarium($this->researcher, 30000);
        // A period whose last month is after the termination month.
        $lastMonthLate = $this->createBatch('2026-11', '2026-12');
        $endorsedLate = $this->createBatch('2026-10');
        foreach ([$lastMonthLate, $endorsedLate] as $batch) {
            $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/submit")->assertOk();
        }
        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$endorsedLate->id}/endorse")->assertOk();
        AuditLogger::muted(fn () => $this->project->update(['status' => 'terminated', 'terminated_at' => '2026-09-30']));
        $message = 'This project was terminated on Sep 30, 2026; spending dated after that cannot be approved or verified.';

        $this->postJson("/api/payroll-batches/{$lastMonthLate->id}/endorse")
            ->assertStatus(422)->assertJsonPath('errors.period.0', $message);

        $this->actingAs($this->finance)->postJson("/api/payroll-batches/{$endorsedLate->id}/verify")
            ->assertStatus(422)->assertJsonPath('errors.period.0', $message);
        $this->assertSame('endorsed', $endorsedLate->fresh()->workflow_status);
        $this->postJson("/api/payroll-batches/{$endorsedLate->id}/reject", ['reason' => 'Paid after the termination.'])->assertOk();
        $this->assertSame('returned', $endorsedLate->fresh()->workflow_status);
    }

    public function test_an_escalated_payroll_follows_the_same_rule_for_the_program_leader(): void
    {
        // The batch pays the Project Leader, so the Program Leader approves it.
        $this->setHonorarium($this->researcher, 30000);
        $this->setHonorarium($this->projectLeader, 45000);
        $november = $this->createBatch('2026-11');
        $december = $this->createBatch('2026-12');
        foreach ([$november, $december] as $batch) {
            $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/submit")
                ->assertOk()->assertJsonPath('batch.escalated_step', 'approve');
        }
        $this->terminate();

        $this->actingAs($this->programLeader)
            ->postJson("/api/program/approvals/{$december->fresh()->approval_request_id}/decision", ['decision' => 'approved'])
            ->assertStatus(422)->assertJsonPath('errors.period.0', self::AFTER_TERMINATION);
        $this->assertSame('submitted', $december->fresh()->workflow_status);
        $this->assertSame('pending', ApprovalRequest::find($december->fresh()->approval_request_id)->status);

        $this->postJson("/api/program/approvals/{$november->fresh()->approval_request_id}/decision", ['decision' => 'approved'])->assertOk();
        $this->assertSame('endorsed', $november->fresh()->workflow_status);

        $this->postJson("/api/program/approvals/{$december->fresh()->approval_request_id}/decision", ['decision' => 'rejected', 'remarks' => 'Paid after the termination.'])->assertOk();
        $this->assertSame('returned', $december->fresh()->workflow_status);
    }

    public function test_an_escalated_payroll_verify_step_is_refused_after_the_termination_month(): void
    {
        // The only Finance/Admin left prepared the batch: the verify step goes to the Program Leader.
        AuditLogger::muted(fn () => \App\Models\ProjectUser::where('project_id', $this->project->id)->where('user_id', $this->finance2->id)->delete());
        $this->setHonorarium($this->researcher, 30000);
        $december = $this->createBatch('2026-12', null, $this->finance);
        $this->actingAs($this->finance)->postJson("/api/payroll-batches/{$december->id}/submit")->assertOk();
        $this->actingAs($this->projectLeader)->postJson("/api/payroll-batches/{$december->id}/endorse")
            ->assertOk()->assertJsonPath('batch.escalated_step', 'verify');
        $this->terminate();

        $approvalId = $december->fresh()->approval_request_id;
        $this->actingAs($this->programLeader)->postJson("/api/program/approvals/{$approvalId}/decision", ['decision' => 'approved'])
            ->assertStatus(422)->assertJsonPath('errors.period.0', self::AFTER_TERMINATION);
        $this->assertSame('endorsed', $december->fresh()->workflow_status);
        $this->postJson("/api/program/approvals/{$approvalId}/decision", ['decision' => 'rejected', 'remarks' => 'Paid after the termination.'])->assertOk();
        $this->assertSame('returned', $december->fresh()->workflow_status);
    }

    // ------------------------------------------------------------ Part B: purchase requests

    public function test_a_purchase_request_cannot_be_approved_for_closeout_or_terminated_but_can_be_returned(): void
    {
        $states = [
            'for closeout' => ['end_date' => '2026-06-30'],
            'terminated' => ['status' => 'terminated', 'terminated_at' => self::TERMINATED_ON],
        ];
        foreach ($states as $label => $state) {
            AuditLogger::muted(fn () => $this->project->update(['status' => 'ongoing', 'end_date' => '2026-12-31', 'terminated_at' => null]));
            $first = $this->submittedPurchaseRequest();
            $second = $this->submittedPurchaseRequest();
            AuditLogger::muted(fn () => $this->project->update($state));

            $this->actingAs($this->projectLeader)->postJson("/api/purchase-requests/{$first->id}/endorse")
                ->assertStatus(422)->assertJsonPath('errors.project.0', "This project is {$label}; no new spending can be recorded.");
            $this->assertSame('submitted', $first->fresh()->workflow_status);

            $this->postJson("/api/purchase-requests/{$second->id}/return", ['reason' => 'The project is closed.'])->assertOk();
            $this->assertSame('returned', $second->fresh()->workflow_status);
        }
    }

    // ------------------------------------------------------------ helpers

    private function terminate(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['status' => 'terminated', 'terminated_at' => self::TERMINATED_ON]));
    }

    /** Create (and compute) the payroll batch for the period with its payroll file, prepared by $by. */
    private function createBatch(string $month, ?string $to = null, ?User $by = null): PayrollBatch
    {
        $by ??= $this->assistant;
        $this->actingAs($by)->postJson("/api/projects/{$this->project->id}/payroll", array_filter([
            'month' => $month, 'to' => $to, 'lib_category_id' => $this->ps->id,
        ]))->assertCreated();
        [$year, $m] = array_map('intval', explode('-', $month));
        $batch = PayrollBatch::where('project_id', $this->project->id)->where('pay_year', $year)->where('pay_month', $m)->firstOrFail();
        $this->payrollFileFor($batch, $by);

        return $batch;
    }

    /** An approved expense whose verify step went to the Program Leader (no other Finance/Admin may verify it). */
    private function escalatedExpense(string $date): Expense
    {
        $expense = $this->expenseIn('endorsed', $this->finance, true, [
            'expense_date' => $date, 'pl_reviewed_by' => $this->finance2->id, 'pl_reviewed_at' => now(),
        ]);
        $expense = AuditLogger::muted(fn () => app(ExpenseWorkflowService::class)->escalateVerifyIfNeeded($expense, $this->projectLeader));
        $this->assertNotNull($expense->approval_request_id);

        return $expense;
    }

    private function submittedPurchaseRequest(): PurchaseRequest
    {
        return AuditLogger::muted(function () {
            $request = PurchaseRequest::create([
                'project_id' => $this->project->id,
                'lib_category_id' => $this->lineItem->id,
                'requested_by' => $this->assistant->id,
                'description' => 'Laboratory glassware set',
                'quantity' => 3,
                'estimated_amount' => 4500,
                'workflow_status' => 'draft',
            ]);
            $request->documents()->create([
                'uploaded_by' => $this->assistant->id, 'document_type' => 'quotation', 'file_name' => 'q.pdf',
                'file_path' => 'documents/purchase-requests/q.pdf', 'disk' => 'local', 'uploaded_at' => now(),
            ]);
            $request->update(['workflow_status' => 'submitted', 'submitted_at' => now()]);

            return $request->fresh();
        });
    }
}

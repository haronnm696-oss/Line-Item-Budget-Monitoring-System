<?php

namespace Tests\Feature;

use App\Models\Document;
use App\Models\LibCategory;
use App\Models\PayrollBatch;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Models\User;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * The Research Assistant and the Project Leader share the project's records:
 * the Project Leader reads every purchase request, payroll, routing and
 * disbursement of their own project (never another one) and changes none of
 * them; every Research Assistant of the project sees all of them, but only
 * the maker edits, cancels or routes one. Both add and delete their own
 * documents, and each side is told what the other adds.
 */
class SharedRecordsTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private const PR_ROUTE = ['OP', 'OVCRED', 'BUDGET', 'ACCOUNTING', 'CASHIER'];

    private User $assistant2;
    private LibCategory $ps;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
        $this->assistant2 = AuditLogger::muted(fn () => $this->member('research-assistant'));
        $this->ps = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'PS',
            'line_item_name' => 'Salaries of project staff', 'allocated_amount' => 900000,
        ]));
    }

    public function test_the_project_leader_reads_every_record_of_their_project_without_any_action(): void
    {
        $request = $this->draftRequest();
        $this->routeTo($request, 'OVCRED');
        $base = "/api/projects/{$this->project->id}/my-submissions";

        $list = $this->actingAs($this->projectLeader)->getJson("{$base}?tab=all&type=purchase_request")->assertOk();
        $this->assertSame([$request->id], array_column($list->json('items'), 'id'));
        $this->assertSame($this->assistant->name, $list->json('items.0.prepared_by.name'));

        $item = $this->getJson("{$base}/purchase_request/{$request->id}")->assertOk();
        $this->assertSame(['OP', 'OVCRED'], array_column($item->json('item.routing.steps'), 'office'));
        $this->assertSame($this->assistant->name, $item->json('item.routing.steps.0.recorded_by'));
        $this->assertNotNull($item->json('item.routing.steps.0.recorded_at'));
        foreach (['can_edit', 'can_delete', 'can_cancel', 'can_route', 'can_issue_check', 'can_back_to_draft', 'can_undo_step', 'can_set_numbers', 'can_upload'] as $flag) {
            $this->assertFalse($item->json("item.{$flag}"), "{$flag} is false for the Project Leader");
        }

        $this->getJson("/api/projects/{$this->project->id}/payroll?month=2026-10")->assertOk();
        $this->getJson("/api/projects/{$this->project->id}/routing")->assertOk();
        $this->getJson("/api/projects/{$this->project->id}/disbursements")->assertOk();
        $this->getJson("/api/projects/{$this->project->id}/documents")->assertOk();
    }

    public function test_nobody_reads_the_records_of_a_project_that_is_not_theirs(): void
    {
        $request = $this->draftRequest();
        $otherLeader = $this->freeLeader();
        AuditLogger::muted(fn () => $this->assignTo($otherLeader, $this->otherProject, 'project-leader'));

        foreach ([$otherLeader, $this->outsider] as $user) {
            $this->actingAs($user)->getJson("/api/projects/{$this->project->id}/my-submissions?tab=all")->assertForbidden();
            $this->getJson("/api/projects/{$this->project->id}/my-submissions/purchase_request/{$request->id}")->assertForbidden();
            $this->getJson("/api/projects/{$this->project->id}/payroll")->assertForbidden();
            $this->getJson("/api/projects/{$this->project->id}/documents")->assertForbidden();
        }
        // The other project's leader reads their own project (it has no records yet).
        $this->actingAs($otherLeader)->getJson("/api/projects/{$this->otherProject->id}/my-submissions?tab=all")->assertOk()->assertJsonPath('items', []);
        // Researchers and Finance/Admin keep their own pages: not these lists.
        foreach ([$this->researcher, $this->finance] as $user) {
            $this->actingAs($user)->getJson("/api/projects/{$this->project->id}/my-submissions?tab=all")->assertForbidden();
        }
    }

    public function test_the_project_leader_cannot_add_or_change_payroll_purchase_requests_routing_or_checks(): void
    {
        $request = $this->draftRequest();
        $batch = $this->draftBatch();
        $row = $batch->rows()->firstOrFail();
        $this->actingAs($this->projectLeader);

        $this->postJson("/api/projects/{$this->project->id}/purchase-requests", $this->requestPayload())->assertForbidden();
        $this->patchJson("/api/purchase-requests/{$request->id}", ['purpose' => 'Changed'])->assertForbidden();
        $this->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'No'])->assertForbidden();
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-11', 'lib_category_id' => $this->ps->id])->assertForbidden();
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => '2026-10'])->assertForbidden();
        $this->patchJson("/api/payroll/{$row->id}", ['lib_category_id' => $this->ps->id])->assertForbidden();
        $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))->assertForbidden();
        $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", $this->step('OVCRED'))->assertForbidden();

        $this->routeTo($request, 'CASHIER');
        $this->actingAs($this->projectLeader)
            ->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-PL', 'date_issued' => $this->day(0)])
            ->assertForbidden();
        $this->assertSame(['routing', 'draft'], [$request->fresh()->workflow_status, $batch->fresh()->workflow_status]);
        $this->assertSame(1, PurchaseRequest::count());
    }

    public function test_every_assistant_sees_the_records_but_only_the_maker_changes_or_routes_them(): void
    {
        $request = $this->draftRequest();
        $batch = $this->draftBatch();
        $base = "/api/projects/{$this->project->id}/my-submissions";

        $list = $this->actingAs($this->assistant2)->getJson("{$base}?tab=all")->assertOk();
        $this->assertEqualsCanonicalizing(['purchase_request-' . $request->id, 'payroll-' . $batch->id], array_column($list->json('items'), 'key'));

        $theirs = $this->getJson("{$base}/purchase_request/{$request->id}")->assertOk();
        $this->assertSame([false, false, false], [$theirs->json('item.can_edit'), $theirs->json('item.can_route'), $theirs->json('item.can_cancel')]);
        $this->assertSame($this->assistant->name, $theirs->json('item.prepared_by.name'));
        $this->getJson("/api/projects/{$this->project->id}/payroll?month=2026-10")->assertOk()->assertJsonPath('batch.can_edit', false);

        $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('OP'))->assertForbidden();
        $this->postJson("/api/payroll-batches/{$batch->id}/routing-steps", $this->step('OVCRED'))->assertForbidden();
        $this->postJson("/api/payroll-batches/{$batch->id}/cancel", ['reason' => 'Not mine'])->assertForbidden();
        $this->postJson("/api/projects/{$this->project->id}/payroll/compute", ['month' => '2026-10'])->assertForbidden();

        // The maker routes it; at the Cashier only the maker enters the check too.
        $this->routeTo($request, 'CASHIER');
        $mine = $this->actingAs($this->assistant)->getJson("{$base}/purchase_request/{$request->id}")->assertOk();
        $this->assertTrue($mine->json('item.can_issue_check'));
        $theirs = $this->actingAs($this->assistant2)->getJson("{$base}/purchase_request/{$request->id}")->assertOk();
        $this->assertFalse($theirs->json('item.can_issue_check'));
        $this->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-2', 'date_issued' => $this->day(0)])
            ->assertForbidden()
            ->assertJsonPath('message', 'Only the Research Assistant who prepared it can enter its check.');
        $this->assertSame('routing', $request->fresh()->workflow_status);

        // "Add disbursement" lists who made each record (maker_id), so it offers only the user's own.
        $routing = collect($this->getJson("/api/projects/{$this->project->id}/routing")->assertOk()->json('routing'));
        $this->assertSame($this->assistant->id, $routing->firstWhere('id', $request->id)['maker_id']);

        $this->actingAs($this->assistant)
            ->postJson("/api/purchase-requests/{$request->id}/issue-check", ['check_no' => 'CHK-2', 'date_issued' => $this->day(0)])
            ->assertOk();
    }

    public function test_only_the_research_assistant_who_prepared_a_payroll_enters_its_check(): void
    {
        $batch = $this->draftBatch();
        foreach (['OVCRED', 'BUDGET', 'ACCOUNTING', 'CASHIER'] as $index => $office) {
            $this->actingAs($this->assistant)->postJson("/api/payroll-batches/{$batch->id}/routing-steps", $this->step($office, 4 - $index))->assertSuccessful();
        }
        $issue = fn ($user) => $this->actingAs($user)
            ->postJson("/api/payroll-batches/{$batch->id}/issue-check", ['check_no' => 'CHK-PAY', 'date_issued' => $this->day(0)]);

        $routing = collect($this->actingAs($this->assistant2)->getJson("/api/projects/{$this->project->id}/routing")->assertOk()->json('routing'));
        $this->assertSame($this->assistant->id, $routing->firstWhere('id', $batch->id)['maker_id']);

        $issue($this->assistant2)->assertForbidden();
        $issue($this->projectLeader)->assertForbidden();
        $this->assertSame('routing', $batch->fresh()->workflow_status);
        $issue($this->assistant)->assertOk();
        $this->assertSame('paid', $batch->fresh()->workflow_status);
    }

    public function test_a_disbursement_comes_only_from_a_record_whose_routing_reached_the_cashier(): void
    {
        $request = $this->draftRequest();
        $check = fn (PurchaseRequest $r, string $no) => $this->actingAs($this->assistant)
            ->postJson("/api/purchase-requests/{$r->id}/issue-check", ['check_no' => $no, 'date_issued' => $this->day(0)]);

        // A draft, or a request still on its way, gets no check.
        $check($request, 'CHK-100')->assertStatus(422);
        $this->routeTo($request, 'ACCOUNTING');
        $check($request, 'CHK-100')->assertStatus(422)->assertJsonValidationErrors('check_no');
        $this->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step('CASHIER', 0))->assertOk();
        $check($request, 'CHK-100')->assertOk();

        // One check per request, and a check number once per project.
        $check($request->fresh(), 'CHK-101')->assertStatus(422);
        $second = $this->draftRequest();
        $this->routeTo($second, 'CASHIER');
        $check($second, 'CHK-100')->assertStatus(422)
            ->assertJsonPath('errors.check_no.0', 'This check number is already recorded for another purchase request or payroll of this project.');

        $list = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/disbursements")->assertOk();
        $this->assertSame(['CHK-100'], array_column($list->json('disbursements'), 'check_no'));
    }

    public function test_the_project_leader_and_the_assistant_add_and_delete_only_their_own_documents(): void
    {
        $url = "/api/projects/{$this->project->id}/documents";

        $leaderDoc = $this->actingAs($this->projectLeader)
            ->post($url, ['document_type' => 'report', 'file' => $this->uniqueUpload('progress.pdf')], ['Accept' => 'application/json'])
            ->assertCreated()->json('document.id');
        $assistantDoc = $this->actingAs($this->assistant)
            ->post($url, ['document_type' => 'receipt', 'file' => $this->uniqueUpload('receipt.pdf')], ['Accept' => 'application/json'])
            ->assertCreated()->json('document.id');
        foreach ([$this->researcher, $this->finance] as $user) {
            $this->actingAs($user)->post($url, ['document_type' => 'report', 'file' => $this->uniqueUpload('x.pdf')], ['Accept' => 'application/json'])->assertForbidden();
        }
        $this->actingAs($this->assistant)->post($url, ['document_type' => 'moa', 'file' => $this->uniqueUpload('moa.pdf')], ['Accept' => 'application/json'])
            ->assertStatus(422)->assertJsonValidationErrors('document_type');

        $rows = collect($this->actingAs($this->assistant)->getJson($url)->assertOk()->json('documents'))->keyBy('id');
        $this->assertSame(['Project Leader', false, true], [$rows[$leaderDoc]['uploaded_by']['role'], $rows[$leaderDoc]['can_delete'], $rows[$leaderDoc]['shared']]);
        $this->assertSame(['Research Assistant', true], [$rows[$assistantDoc]['uploaded_by']['role'], $rows[$assistantDoc]['can_delete']]);
        $this->assertNotNull($rows[$leaderDoc]['uploaded_at']);
        // Not among the Program Leader's project documents (MOA, Forms).
        $this->assertSame([], $this->getJson("/api/projects/{$this->project->id}/project-documents")->assertOk()->json('documents'));

        // Each side is told about the other's upload, with a link to the document.
        $this->assertNotifiedOf($this->assistant, 'document', 'uploaded', "/documents?project={$this->project->id}&doc={$leaderDoc}");
        $this->assertNotifiedOf($this->assistant2, 'document', 'uploaded', "/documents?project={$this->project->id}&doc={$leaderDoc}");
        $this->assertNotifiedOf($this->projectLeader, 'document', 'uploaded', "/documents?project={$this->project->id}&doc={$assistantDoc}");
        $this->actingAs($this->assistant)->getJson('/api/notifications')->assertOk()
            ->assertJsonPath('notifications.0.record', ['type' => 'document', 'id' => $leaderDoc]);

        // Only the uploader deletes.
        $this->actingAs($this->assistant)->deleteJson("/api/documents/{$leaderDoc}")->assertForbidden();
        $this->actingAs($this->projectLeader)->deleteJson("/api/documents/{$assistantDoc}")->assertForbidden();
        $this->actingAs($this->projectLeader)->deleteJson("/api/documents/{$leaderDoc}")->assertOk();
        $this->actingAs($this->assistant)->deleteJson("/api/documents/{$assistantDoc}")->assertOk();
        $this->assertSame(0, Document::count());
    }

    public function test_the_project_leader_is_told_what_the_assistant_adds_and_sees_it_on_the_overview(): void
    {
        $id = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/purchase-requests", $this->requestPayload())
            ->assertCreated()->json('purchase_request.id');
        $this->assertNotifiedOf($this->projectLeader, 'purchase_request', 'created', "/purchase-requests?project={$this->project->id}&open=purchase_request-{$id}");

        $batch = $this->draftBatch();
        $this->assertNotifiedOf($this->projectLeader, 'payroll', 'created', "/payroll?project={$this->project->id}&month=2026-10&open=payroll-{$batch->id}");

        $request = PurchaseRequest::findOrFail($id);
        $this->quotationFor($request, $this->assistant);
        $this->routeTo($request, 'CASHIER');
        $this->assertNotifiedOf($this->projectLeader, 'purchase_request', 'routing_completed', "/purchase-requests?project={$this->project->id}&open=purchase_request-{$id}");

        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$id}/issue-check", ['check_no' => 'CHK-9', 'date_issued' => $this->day(0)])->assertOk();
        $this->assertNotifiedOf($this->projectLeader, 'purchase_request', 'check_issued', "/disbursements?project={$this->project->id}");
        // Nobody is told about their own action.
        $this->assertSame(0, $this->assistant->notifications()->count());

        $activity = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/leader-overview")->assertOk()->json('assistant_activity');
        $this->assertLessThanOrEqual(5, count($activity));
        $this->assertContains("/purchase-requests?project={$this->project->id}&open=purchase_request-{$id}", array_column($activity, 'link'));
        $this->assertContains("/disbursements?project={$this->project->id}", array_column($activity, 'link'));
        $this->assertSame($this->assistant->name, $activity[0]['actor']);
    }

    public function test_payroll_months_never_overlap_unless_the_earlier_one_is_cancelled(): void
    {
        $batch = $this->draftBatch();
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-09', 'to' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertStatus(422)->assertJsonValidationErrors('period');

        $this->postJson("/api/payroll-batches/{$batch->id}/cancel", ['reason' => 'Wrong months'])->assertOk();
        $this->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-09', 'to' => '2026-11', 'lib_category_id' => $this->ps->id])
            ->assertCreated();
    }

    // ------------------------------------------------------------ helpers

    private function requestPayload(): array
    {
        return [
            'purpose' => 'Laboratory glassware set', 'supplier' => 'Iligan Lab Supply', 'funding_source' => 'funder',
            'items' => [['lib_category_id' => $this->lineItem->id, 'quantity' => 3, 'unit' => 'pc', 'description' => 'Beakers', 'unit_cost' => 1500]],
        ];
    }

    private function draftRequest(): PurchaseRequest
    {
        return AuditLogger::muted(function () {
            $request = PurchaseRequest::create([
                'project_id' => $this->project->id, 'requested_by' => $this->assistant->id, 'lib_category_id' => $this->lineItem->id,
                'description' => 'Laboratory glassware set', 'supplier' => 'Iligan Lab Supply', 'quantity' => 3,
                'estimated_amount' => 4500, 'workflow_status' => 'draft',
            ]);
            PurchaseRequestItem::create([
                'purchase_request_id' => $request->id, 'lib_category_id' => $this->lineItem->id, 'funding_source' => 'funder',
                'quantity' => 3, 'unit' => 'pc', 'description' => 'Beakers', 'unit_cost' => 1500, 'estimated_cost' => 4500, 'sort_order' => 0,
            ]);
            $this->quotationFor($request, $this->assistant);

            return $request->fresh();
        });
    }

    private function draftBatch(): PayrollBatch
    {
        $this->setHonorarium($this->assistant, 10000);
        $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/payroll", ['month' => '2026-10', 'to' => '2026-10', 'lib_category_id' => $this->ps->id])
            ->assertCreated();

        return PayrollBatch::where('project_id', $this->project->id)->where('workflow_status', 'draft')->latest('id')->firstOrFail();
    }

    private function routeTo(PurchaseRequest $request, string $office): void
    {
        $days = count(self::PR_ROUTE);
        // Continue from the office it is at now (none yet: the first one).
        $current = $request->fresh()->current_office;
        $start = $current === null ? 0 : array_search($current, self::PR_ROUTE, true) + 1;
        foreach (array_slice(self::PR_ROUTE, $start, null, true) as $index => $step) {
            $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/routing-steps", $this->step($step, $days - $index))->assertSuccessful();
            if ($step === $office) {
                return;
            }
        }
    }

    private function step(string $office, int $daysAgo = 3): array
    {
        return ['office' => $office, 'received_at' => $this->day($daysAgo)];
    }

    private function day(int $daysAgo): string
    {
        return now()->subDays($daysAgo)->toDateString();
    }

    private function assertNotifiedOf(User $user, string $kind, string $event, string $link): void
    {
        $rows = DB::table('notifications')->where('notifiable_id', $user->id)->get()
            ->map(fn ($n) => json_decode($n->data, true))
            ->filter(fn ($data) => ($data['kind'] ?? null) === $kind && ($data['event'] ?? null) === $event);
        $this->assertCount(1, $rows, "{$user->name}: one {$kind} {$event} notification");
        $this->assertSame($link, $rows->first()['link']);
    }
}

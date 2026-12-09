<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\PurchaseRequest;
use App\Models\User;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Purchase requests: the Research Assistant makes the draft and routes it
 * (a quotation or invoice is needed); no approval by the Project Leader or
 * Finance/Admin. One audit entry per step. The routing and the check:
 * DisbursementRoutingTest.
 */
class PurchaseRequestTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->releaseFunds(); // funder spending starts after a release
    }

    public function test_full_path_with_documents_audit_and_notifications(): void
    {
        $audit = AuditTrail::count();
        $id = $this->actingAs($this->assistant)
            ->postJson("/api/projects/{$this->project->id}/purchase-requests", $this->payload())
            ->assertCreated()
            ->assertJsonPath('purchase_request.workflow_status', 'draft')
            ->assertJsonPath('purchase_request.estimated_amount', 4500)
            ->json('purchase_request.id');
        $this->assertStep($audit, 'created', $id);

        // Routing needs a quotation or invoice.
        $this->startRouting(PurchaseRequest::findOrFail($id))
            ->assertStatus(422)
            ->assertJsonPath('errors.documents.0', 'Attach a quotation or invoice before routing.');
        $this->upload($id, 'other')->assertCreated();
        $this->startRouting(PurchaseRequest::findOrFail($id))->assertStatus(422);

        $audit = AuditTrail::count();
        $this->upload($id, 'quotation')->assertCreated();
        $this->assertSame($audit + 1, AuditTrail::count()); // the upload

        $audit = AuditTrail::count();
        $this->startRouting(PurchaseRequest::findOrFail($id))->assertCreated()->assertJsonPath('routing.workflow_status', 'routing');
        $this->assertStep($audit, 'routed', $id);
        // The Project Leader and both Finance/Admin are told routing started; nobody approves.
        foreach ([$this->projectLeader, $this->finance, $this->finance2] as $user) {
            $this->assertSame(1, $user->notifications()->get()->filter(fn ($n) => $n->data['event'] === 'routing_started')->count());
        }
        $this->assertSame(3, DB::table('notifications')->count());

        // No approval routes, and no edits or uploads while in routing.
        $this->actingAs($this->projectLeader)->postJson("/api/purchase-requests/{$id}/endorse")->assertStatus(404);
        $this->actingAs($this->finance)->postJson("/api/purchase-requests/{$id}/verify")->assertStatus(404);
        $this->actingAs($this->assistant)->patchJson("/api/purchase-requests/{$id}", ['quantity' => 9])->assertStatus(422);
        $this->upload($id, 'invoice')->assertStatus(422);
    }

    public function test_an_office_sends_it_back_with_remarks_and_it_is_fixed_and_routed_again(): void
    {
        $request = $this->draft();
        $this->quotationFor($request, $this->assistant);
        $this->startRouting($request)->assertCreated();

        $this->postJson("/api/purchase-requests/{$request->id}/back-to-draft", ['remarks' => ''])->assertStatus(422);
        $audit = AuditTrail::count();
        $this->postJson("/api/purchase-requests/{$request->id}/back-to-draft", ['remarks' => 'Get a second quotation.'])
            ->assertOk()->assertJsonPath('routing.workflow_status', 'draft');
        $this->assertStep($audit, 'returned_to_draft', $request->id);
        $this->assertSame('Get a second quotation.', $request->fresh()->return_reason);

        $this->patchJson("/api/purchase-requests/{$request->id}", ['estimated_amount' => 4000])
            ->assertOk()->assertJsonPath('purchase_request.estimated_amount', 4000);
        $this->startRouting($request->fresh())->assertCreated()->assertJsonPath('routing.round', 2);
        $this->assertNull($request->fresh()->return_reason);
    }

    public function test_only_research_assistants_make_purchase_requests_and_the_numbers_are_theirs(): void
    {
        foreach ([$this->projectLeader, $this->finance, $this->researcher, $this->programLeader, $this->outsider] as $user) {
            $this->actingAs($user)
                ->postJson("/api/projects/{$this->project->id}/purchase-requests", $this->payload())
                ->assertForbidden();
        }
        $this->actingAs($this->outsider)->getJson("/api/projects/{$this->project->id}/purchase-requests")->assertForbidden();

        // PR, SAI and ALOBS numbers: optional, entered by the Research Assistant who made it.
        $request = $this->draft();
        $this->actingAs($this->finance)->patchJson("/api/purchase-requests/{$request->id}/numbers", ['pr_no' => 'PR-1'])->assertForbidden();
        $this->actingAs($this->member('research-assistant'))->patchJson("/api/purchase-requests/{$request->id}/numbers", ['pr_no' => 'PR-1'])->assertForbidden();
        $this->actingAs($this->assistant)->patchJson("/api/purchase-requests/{$request->id}/numbers", ['pr_no' => ' PR-2026-11-004 ', 'pr_date' => '2026-11-20'])
            ->assertOk()->assertJsonPath('purchase_request.pr_no', 'PR-2026-11-004')->assertJsonPath('purchase_request.pr_date', '2026-11-20');
        $this->patchJson("/api/purchase-requests/{$request->id}/numbers", ['pr_no' => ''])->assertOk()->assertJsonPath('purchase_request.pr_no', null);
    }

    public function test_only_the_requester_deletes_and_only_a_draft(): void
    {
        $mine = $this->draft();
        $theirs = $this->draft($this->finance);
        $submitted = $this->submitted();

        $this->actingAs($this->assistant)->deleteJson("/api/purchase-requests/{$theirs->id}")->assertForbidden();
        $this->deleteJson("/api/purchase-requests/{$submitted->id}")->assertStatus(422);

        $audit = AuditTrail::count();
        $this->deleteJson("/api/purchase-requests/{$mine->id}")->assertOk();
        $this->assertStep($audit, 'deleted', $mine->id);
        $this->assertSoftDeleted('purchase_requests', ['id' => $mine->id]);

        $ids = array_column($this->getJson("/api/projects/{$this->project->id}/purchase-requests")->json('purchase_requests'), 'id');
        $this->assertEqualsCanonicalizing([$theirs->id, $submitted->id], $ids);
        $filtered = $this->getJson("/api/projects/{$this->project->id}/purchase-requests?workflow_status=submitted")->json('purchase_requests');
        $this->assertSame([$submitted->id], array_column($filtered, 'id'));
    }

    public function test_validation(): void
    {
        $foreign = AuditLogger::muted(fn () => \App\Models\LibCategory::create([
            'project_id' => $this->otherProject->id, 'category_type' => 'MOOE', 'line_item_name' => 'X', 'allocated_amount' => 1,
        ]));
        $this->actingAs($this->assistant);
        $this->postJson("/api/projects/{$this->project->id}/purchase-requests", $this->payload(['lib_category_id' => $foreign->id]))
            ->assertStatus(422)->assertJsonValidationErrors(['lib_category_id']);
        $this->postJson("/api/projects/{$this->project->id}/purchase-requests", $this->payload(['quantity' => 0, 'estimated_amount' => -1]))
            ->assertStatus(422)->assertJsonValidationErrors(['quantity', 'estimated_amount']);
    }

    public function test_supplier_is_optional_and_returned(): void
    {
        $this->actingAs($this->assistant);
        $url = "/api/projects/{$this->project->id}/purchase-requests";

        $with = $this->postJson($url, $this->payload(['supplier' => '  ABC Lab Supply  ']))
            ->assertCreated()
            ->assertJsonPath('purchase_request.supplier', 'ABC Lab Supply')
            ->json('purchase_request.id');
        $without = $this->postJson($url, $this->payload())
            ->assertCreated()
            ->assertJsonPath('purchase_request.supplier', null)
            ->json('purchase_request.id');
        $blank = $this->postJson($url, $this->payload(['supplier' => '']))
            ->assertCreated()
            ->assertJsonPath('purchase_request.supplier', null)
            ->json('purchase_request.id');

        $rows = collect($this->getJson($url)->assertOk()->json('purchase_requests'))->keyBy('id');
        $this->assertSame('ABC Lab Supply', $rows[$with]['supplier']);
        $this->assertNull($rows[$without]['supplier']);
        $this->assertNull($rows[$blank]['supplier']);

        // Editable on a draft, and can be cleared.
        $this->patchJson("/api/purchase-requests/{$without}", ['supplier' => 'XYZ Trading'])
            ->assertOk()->assertJsonPath('purchase_request.supplier', 'XYZ Trading');
        $this->patchJson("/api/purchase-requests/{$with}", ['supplier' => null])
            ->assertOk()->assertJsonPath('purchase_request.supplier', null);

        // A request created without the field (as existing rows were) stays blank.
        $this->assertNull($this->draft()->fresh()->supplier);
    }

    public function test_supplier_is_at_most_255_characters(): void
    {
        $this->actingAs($this->assistant);
        $url = "/api/projects/{$this->project->id}/purchase-requests";
        $this->postJson($url, $this->payload(['supplier' => str_repeat('a', 256)]))
            ->assertStatus(422)->assertJsonValidationErrors(['supplier']);
        $this->postJson($url, $this->payload(['supplier' => str_repeat('a', 255)]))->assertCreated();
        $this->postJson($url, $this->payload(['supplier' => ['not', 'a', 'string']]))
            ->assertStatus(422)->assertJsonValidationErrors(['supplier']);
    }

    public function test_an_expense_links_only_to_an_approved_open_request_of_the_same_line_item(): void
    {
        $approved = $this->approved();
        $other = AuditLogger::muted(fn () => \App\Models\LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'MOOE', 'line_item_name' => 'Travel', 'allocated_amount' => 9000,
        ]));
        $this->actingAs($this->assistant);
        $record = fn (array $extra) => $this->postJson("/api/projects/{$this->project->id}/expenses", $this->expensePayload($extra));

        $record(['purchase_request_id' => $approved->id, 'lib_category_id' => $other->id])
            ->assertStatus(422)->assertJsonPath('errors.purchase_request_id.0', 'Link an approved purchase request of the same project and line item.');
        $record(['purchase_request_id' => $this->submitted()->id])
            ->assertStatus(422)->assertJsonPath('errors.purchase_request_id.0', 'Only an approved purchase request can be linked; this one is submitted.');
        $this->assertSame(0, \App\Models\Expense::count()); // refused links store nothing

        $record(['purchase_request_id' => $approved->id])->assertCreated();
        $record(['purchase_request_id' => $approved->id])
            ->assertStatus(422)->assertJsonPath('errors.purchase_request_id.0', 'Only an approved purchase request can be linked; this one is fulfilled.');

        // A request of another project is not found for this project.
        $foreign = AuditLogger::muted(fn () => PurchaseRequest::create([
            'project_id' => $this->otherProject->id, 'lib_category_id' => $other->id, 'requested_by' => $this->outsider->id,
            'description' => 'x', 'quantity' => 1, 'estimated_amount' => 1, 'workflow_status' => 'endorsed',
        ]));
        $record(['purchase_request_id' => $foreign->id])->assertStatus(422)->assertJsonValidationErrors(['purchase_request_id']);
    }

    public function test_an_unlinked_draft_can_be_linked_when_edited(): void
    {
        $approved = $this->approved();
        $draft = $this->expenseIn('draft');

        $this->actingAs($this->assistant)->patchJson("/api/expenses/{$draft->id}", ['purchase_request_id' => $approved->id])
            ->assertOk()->assertJsonPath('expense.purchase_request_id', $approved->id);
        $this->assertSame('fulfilled', $approved->fresh()->workflow_status);
        $this->assertSame($this->assistant->id, (int) $approved->fresh()->fulfilled_by);

        // The link cannot be swapped, and a linked expense stays on the request's line item.
        $this->patchJson("/api/expenses/{$draft->id}", ['purchase_request_id' => $this->approved()->id])
            ->assertStatus(422)->assertJsonPath('errors.purchase_request_id.0', 'This expense is already linked to a purchase request.');
    }

    public function test_only_the_research_assistant_who_made_it_cancels_a_draft_with_a_reason(): void
    {
        $request = $this->draft();

        foreach ([$this->projectLeader, $this->finance, $this->researcher, $this->programLeader, $this->outsider] as $user) {
            $this->actingAs($user)->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'x'])->assertForbidden();
        }
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => ' '])
            ->assertStatus(422)->assertJsonValidationErrors(['reason']);

        $audit = AuditTrail::count();
        $this->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'Budget moved to travel.'])
            ->assertOk()->assertJsonPath('routing.workflow_status', 'cancelled');
        $this->assertStep($audit, 'cancelled', $request->id);
        $this->assertSame(['Budget moved to travel.', $this->assistant->id], [$request->fresh()->cancel_reason, (int) $request->fresh()->cancelled_by]);

        // Not again, and not an older approved request.
        $this->postJson("/api/purchase-requests/{$request->id}/cancel", ['reason' => 'again'])->assertStatus(422);
        $this->postJson("/api/purchase-requests/{$this->approved()->id}/cancel", ['reason' => 'x'])->assertStatus(422);
    }

    // ------------------------------------------------------------ helpers

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'lib_category_id' => $this->lineItem->id,
            'description' => 'Laboratory glassware set',
            'quantity' => 3,
            'estimated_amount' => 4500,
        ], $overrides);
    }

    private function draft(?User $by = null): PurchaseRequest
    {
        return AuditLogger::muted(fn () => PurchaseRequest::create($this->payload([
            'project_id' => $this->project->id,
            'requested_by' => ($by ?? $this->assistant)->id,
            'workflow_status' => 'draft',
        ])));
    }

    private function submitted(?User $by = null): PurchaseRequest
    {
        $request = $this->draft($by);
        AuditLogger::muted(function () use ($request, $by) {
            $request->documents()->create([
                'uploaded_by' => ($by ?? $this->assistant)->id, 'document_type' => 'quotation', 'file_name' => 'q.pdf',
                'file_path' => 'documents/purchase-requests/q.pdf', 'disk' => 'local', 'uploaded_at' => now(),
            ]);
            $request->update(['workflow_status' => 'submitted', 'submitted_at' => now()]);
        });

        return $request->fresh();
    }

    private function approved(): PurchaseRequest
    {
        $request = $this->submitted();
        AuditLogger::muted(fn () => $request->update([
            'workflow_status' => 'endorsed', 'pl_reviewed_by' => $this->projectLeader->id, 'pl_reviewed_at' => now(),
        ]));

        return $request->fresh();
    }

    private function upload(int $id, string $type)
    {
        return $this->actingAs($this->assistant)->post("/api/purchase-requests/{$id}/documents", [
            'file' => $this->uniqueUpload('quote.pdf', 30),
            'document_type' => $type,
        ], ['Accept' => 'application/json']);
    }

    private function assertStep(int $before, string $action, int $id): void
    {
        $this->assertSame($before + 1, AuditTrail::count(), "one audit entry for {$action}");
        $entry = AuditTrail::latest('id')->firstOrFail();
        $this->assertSame([$action, 'PurchaseRequest', $id, $this->project->id], [$entry->action, $entry->model_type, (int) $entry->model_id, (int) $entry->project_id]);
    }

    private function assertNotified(User $user, string $event, int $id): void
    {
        $rows = $user->notifications()->get()->filter(fn ($n) => ($n->data['kind'] ?? null) === 'purchase_request' && ($n->data['event'] ?? null) === $event);
        $this->assertCount(1, $rows, "{$user->name}: one purchase request {$event} notification");
        $this->assertSame("/purchase-requests?project={$this->project->id}&request={$id}", $rows->first()->data['link']);
    }
}

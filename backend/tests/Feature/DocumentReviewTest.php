<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Services\AuditLogger;
use App\Services\DocumentReviewService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * The Project Leader's review of the files a Research Assistant uploads
 * (DocumentReviewService): New -> Reviewed, or Returned with a note. Only the
 * Project Leader reviews; it never holds up routing or the check.
 */
class DocumentReviewTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        config(['documents.disk' => 'local']);
        Storage::fake('local');
        $this->buildWorkflowFixtures();
        $this->releaseFunds();
    }

    public function test_the_migration_only_adds_nullable_columns_and_older_documents_count_as_reviewed(): void
    {
        foreach (['review_status', 'reviewed_by', 'reviewed_at', 'review_note'] as $column) {
            $this->assertTrue(Schema::hasColumn('documents', $column), $column);
        }
        $request = $this->draftRequest();
        // A document from before the review: no status stored.
        $old = AuditLogger::muted(fn () => $request->documents()->create([
            'uploaded_by' => $this->assistant->id, 'document_type' => 'quotation', 'file_name' => 'old.pdf',
            'file_path' => 'documents/old.pdf', 'disk' => 'local', 'size' => 10, 'mime' => 'application/pdf', 'uploaded_at' => now(),
        ]));
        $this->assertNull($old->review_status);

        $row = collect($this->actingAs($this->projectLeader)->getJson("/api/purchase-requests/{$request->id}/documents")->assertOk()->json('documents'))->firstWhere('id', $old->id);
        $this->assertSame(['reviewed', 'Reviewed'], [$row['review']['status'], $row['review']['label']]);
    }

    public function test_a_research_assistant_upload_is_new_and_counted_in_the_leader_badge(): void
    {
        $request = $this->draftRequest();
        $doc = $this->upload($request);
        $this->assertSame(Document::REVIEW_NEW, $doc->review_status);
        // "Add document" files too.
        $this->actingAs($this->assistant)->post("/api/projects/{$this->project->id}/documents", [
            'file' => $this->pdf('report.pdf'), 'document_type' => 'report',
        ], ['Accept' => 'application/json'])->assertCreated();

        $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/leader-badges")
            ->assertOk()->assertJsonPath('documents', 2);

        // The Project Leader's own upload is not reviewed.
        $this->actingAs($this->projectLeader)->post("/api/projects/{$this->project->id}/documents", [
            'file' => $this->pdf('letter.pdf'), 'document_type' => 'letter',
        ], ['Accept' => 'application/json'])->assertCreated();
        $this->assertNull(Document::where('file_name', 'letter.pdf')->value('review_status'));
        $this->getJson("/api/projects/{$this->project->id}/leader-badges")->assertJsonPath('documents', 2);

        $rows = collect($this->getJson("/api/projects/{$this->project->id}/documents")->assertOk()->json('documents'));
        $this->assertSame('New', $rows->firstWhere('id', $doc->id)['review']['label']);
        $this->assertTrue($rows->firstWhere('id', $doc->id)['can_review']);
        $this->assertNull($rows->firstWhere('file_name', 'letter.pdf')['review']);
    }

    public function test_only_the_project_leader_reviews(): void
    {
        $doc = $this->upload($this->draftRequest());

        foreach ([$this->assistant, $this->finance, $this->researcher, $this->programLeader] as $user) {
            $this->actingAs($user)->postJson("/api/documents/{$doc->id}/review", ['status' => 'reviewed'])->assertForbidden();
        }
        $this->assertSame(Document::REVIEW_NEW, $doc->fresh()->review_status);

        // The Research Assistant sees the status but cannot review.
        $row = collect($this->actingAs($this->assistant)->getJson("/api/projects/{$this->project->id}/documents")->json('documents'))->firstWhere('id', $doc->id);
        $this->assertSame('new', $row['review']['status']);
        $this->assertFalse($row['can_review']);

        $audit = AuditTrail::count();
        $this->actingAs($this->projectLeader)->postJson("/api/documents/{$doc->id}/review", ['status' => 'reviewed'])
            ->assertOk()
            ->assertJsonPath('document.review.status', 'reviewed')
            ->assertJsonPath('document.review.reviewed_by', $this->projectLeader->name);
        $this->assertSame($audit + 1, AuditTrail::count());
        $entry = AuditTrail::latest('id')->first();
        $this->assertSame(['document_reviewed', $this->project->id], [$entry->action, (int) $entry->project_id]);
        $this->getJson("/api/projects/{$this->project->id}/leader-badges")->assertJsonPath('documents', 0);
    }

    public function test_return_needs_a_note_tells_the_research_assistant_and_a_replacement_is_new_again(): void
    {
        $request = $this->draftRequest();
        $doc = $this->upload($request);

        $this->actingAs($this->projectLeader)->postJson("/api/documents/{$doc->id}/review", ['status' => 'returned', 'note' => '  '])
            ->assertStatus(422)->assertJsonPath('errors.note.0', DocumentReviewService::NOTE_REQUIRED);
        $this->assertSame(Document::REVIEW_NEW, $doc->fresh()->review_status);

        DB::table('notifications')->delete();
        $this->postJson("/api/documents/{$doc->id}/review", ['status' => 'returned', 'note' => 'The quotation is not signed.'])
            ->assertOk()->assertJsonPath('document.review.status', 'returned')->assertJsonPath('document.review.note', 'The quotation is not signed.');
        $entry = AuditTrail::latest('id')->first();
        $this->assertSame(['document_returned', 'The quotation is not signed.'], [$entry->action, $entry->reason]);

        // Only the uploader is told.
        $notes = DB::table('notifications')->get();
        $this->assertCount(1, $notes);
        $this->assertSame((int) $this->assistant->id, (int) $notes[0]->notifiable_id);
        $data = json_decode($notes[0]->data, true);
        $this->assertSame(['document', 'returned'], [$data['kind'], $data['event']]);
        $this->assertStringContainsString('The quotation is not signed.', $data['message']);

        // The Research Assistant sees the note.
        $row = collect($this->actingAs($this->assistant)->getJson("/api/purchase-requests/{$request->id}/documents")->json('documents'))->firstWhere('id', $doc->id);
        $this->assertSame(['Returned', 'The quotation is not signed.'], [$row['review']['label'], $row['review']['note']]);

        // The replacement starts as New.
        $replacement = $this->upload($request, 'quote-signed.pdf');
        $this->assertSame(Document::REVIEW_NEW, $replacement->review_status);
        $this->assertSame(Document::REVIEW_RETURNED, $doc->fresh()->review_status);
    }

    public function test_the_review_never_holds_up_routing(): void
    {
        // A returned quotation: routing still starts.
        $request = $this->draftRequest();
        $doc = $this->upload($request);
        $this->actingAs($this->projectLeader)->postJson("/api/documents/{$doc->id}/review", ['status' => 'returned', 'note' => 'Blurry'])->assertOk();
        $this->actingAs($this->assistant)->postJson("/api/purchase-requests/{$request->id}/routing-steps", ['office' => 'OP', 'received_at' => now()->toDateString()])
            ->assertCreated()->assertJsonPath('routing.workflow_status', 'routing');

        // A new (unreviewed) quotation: the same.
        $other = $this->draftRequest();
        $this->upload($other);
        $this->postJson("/api/purchase-requests/{$other->id}/routing-steps", ['office' => 'OP', 'received_at' => now()->toDateString()])->assertCreated();

        // Without a quotation, routing is still refused (unchanged).
        $none = $this->draftRequest();
        $this->postJson("/api/purchase-requests/{$none->id}/routing-steps", ['office' => 'OP', 'received_at' => now()->toDateString()])
            ->assertStatus(422)->assertJsonValidationErrors('documents');
    }

    public function test_the_leader_cannot_review_their_own_upload(): void
    {
        $this->assignTo($this->projectLeader, $this->project, 'research-assistant');
        $request = $this->draftRequest($this->projectLeader);
        $doc = $this->upload($request, 'own.pdf', $this->projectLeader);
        $this->actingAs($this->projectLeader)->postJson("/api/documents/{$doc->id}/review", ['status' => 'reviewed'])->assertForbidden();
    }

    private function draftRequest($maker = null): PurchaseRequest
    {
        $maker ??= $this->assistant;

        return AuditLogger::muted(function () use ($maker) {
            $request = PurchaseRequest::create([
                'project_id' => $this->project->id, 'requested_by' => $maker->id, 'lib_category_id' => $this->lineItem->id,
                'description' => 'Glassware', 'supplier' => 'Iligan Lab Supply', 'quantity' => 1, 'estimated_amount' => 1500,
                'workflow_status' => 'draft',
            ]);
            PurchaseRequestItem::create([
                'purchase_request_id' => $request->id, 'lib_category_id' => $this->lineItem->id, 'funding_source' => 'funder',
                'quantity' => 1, 'unit' => 'pc', 'description' => 'Beaker', 'unit_cost' => 1500, 'estimated_cost' => 1500, 'sort_order' => 0,
            ]);

            return $request->fresh();
        });
    }

    private function upload(PurchaseRequest $request, string $name = 'quote.pdf', $who = null): Document
    {
        $id = $this->actingAs($who ?? $this->assistant)->post("/api/purchase-requests/{$request->id}/documents", [
            'file' => $this->pdf($name), 'document_type' => 'quotation',
        ], ['Accept' => 'application/json'])->assertCreated()->json('document.id');

        return Document::findOrFail($id);
    }

    /** A small PDF with its own bytes (the same bytes twice on a record are refused). */
    private function pdf(string $name): UploadedFile
    {
        return UploadedFile::fake()->createWithContent($name, "%PDF-1.4\n% {$name} " . uniqid('', true) . "\n%%EOF");
    }
}

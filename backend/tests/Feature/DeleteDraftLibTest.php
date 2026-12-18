<?php

namespace Tests\Feature;

use App\Models\ApprovalRequest;
use App\Models\AuditTrail;
use App\Models\LibCategory;
use App\Models\Project;
use App\Models\ProjectPersonnel;
use App\Services\AuditLogger;
use App\Services\FormBImportService;
use App\Services\LibDraftService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * "Delete all line items" of a Draft or Returned LIB (e.g. the wrong file
 * was imported): the project's Project Leader only, refused (422) once
 * anything is linked, by the same check as "Replace the current draft".
 * One transaction, one audit entry; the LIB is an empty Draft again.
 */
class DeleteDraftLibTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        AuditLogger::muted(function () {
            $this->project->update(['lib_status' => Project::LIB_DRAFT]);
            // A second line item: 500,000 + 250,000.
            LibCategory::create([
                'project_id' => $this->project->id, 'category_type' => 'PS',
                'line_item_name' => 'Project Leader', 'allocated_amount' => 250000,
            ]);
        });
        $this->actingAs($this->projectLeader);
    }

    private function url(?Project $project = null): string
    {
        return '/api/projects/' . ($project ?? $this->project)->id . '/line-items';
    }

    private function itemCount(): int
    {
        return LibCategory::where('project_id', $this->project->id)->count();
    }

    private function deleteState()
    {
        return $this->getJson("/api/projects/{$this->project->id}/lib")->assertOk()->json('lib.delete_all');
    }

    public function test_the_project_leader_deletes_every_line_item_in_one_audit_entry(): void
    {
        $this->assertSame(['shown' => true, 'allowed' => true, 'reason' => null, 'count' => 2, 'total' => 750000], $this->deleteState());
        $audits = AuditTrail::count();

        $this->deleteJson($this->url())->assertOk()
            ->assertJsonPath('deleted', 2)
            ->assertJsonPath('message', 'Deleted 2 line items. The LIB is an empty draft again.');

        $this->assertSame(0, $this->itemCount());
        $this->assertSame(Project::LIB_DRAFT, $this->project->fresh()->libStatus());
        // One entry for the whole delete (the observers stay quiet), with the list of what went.
        $this->assertSame($audits + 1, AuditTrail::count());
        $entry = AuditTrail::latest('id')->first();
        $this->assertSame(['line_items_cleared', 'Project', $this->project->id, $this->projectLeader->id], [$entry->action, $entry->model_type, (int) $entry->model_id, (int) $entry->user_id]);
        $this->assertSame(2, $entry->new_values['line_items_deleted']);
        $this->assertSame(['Supplies', 'Project Leader'], array_column($entry->old_values['line_items'], 'line_item_name'));
        $this->assertSame('All 2 line items deleted (₱750,000.00)', $entry->reason);

        // An empty Draft: the button is gone, a second delete is refused, and new line items can be added.
        $this->assertFalse($this->deleteState()['shown']);
        $this->deleteJson($this->url())->assertStatus(422)->assertJsonPath('errors.lib.0', 'The LIB has no line items to delete.');
        $this->getJson("/api/projects/{$this->project->id}/lib")->assertJsonPath('lib.can_edit', true)->assertJsonPath('lib.line_items', 0);
    }

    public function test_a_returned_lib_becomes_an_empty_draft(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_RETURNED, 'lib_return_reason' => 'Wrong file.']));

        $this->deleteJson($this->url())->assertOk()->assertJsonPath('deleted', 2);
        $this->assertSame([Project::LIB_DRAFT, 0], [$this->project->fresh()->libStatus(), $this->itemCount()]);
        $this->assertSame(Project::LIB_RETURNED, AuditTrail::latest('id')->first()->old_values['lib_status']);
    }

    public function test_refused_while_submitted_or_approved(): void
    {
        foreach ([Project::LIB_SUBMITTED, Project::LIB_APPROVED] as $status) {
            AuditLogger::muted(fn () => $this->project->update(['lib_status' => $status]));
            $this->assertFalse($this->deleteState()['shown'], $status);
            $this->deleteJson($this->url())->assertStatus(422)->assertJsonValidationErrors(['lib']);
        }
        $this->assertSame(2, $this->itemCount());
    }

    public function test_only_the_project_leader_of_the_project(): void
    {
        foreach ([$this->assistant, $this->finance, $this->researcher, $this->programLeader] as $user) {
            $this->actingAs($user)->deleteJson($this->url())->assertForbidden();
        }
        $this->actingAs($this->assistant);
        $this->assertFalse($this->deleteState()['shown']);

        // The Project Leader of another project.
        $other = $this->freeLeader();
        AuditLogger::muted(fn () => $this->assignTo($other, $this->otherProject, 'project-leader'));
        $this->actingAs($other)->deleteJson($this->url())->assertForbidden();

        $this->assertSame(2, $this->itemCount());
    }

    /** @return array<string, array{0: callable, 1: string}> */
    public function blockers(): array
    {
        return [
            'a deleted expense' => [function () {
                $this->expenseIn('draft')->delete();
            }, LibDraftService::SPENDING],
            'linked personnel' => [function () {
                $this->setHonorarium($this->assistant, 10000);
                AuditLogger::muted(fn () => ProjectPersonnel::where('project_id', $this->project->id)->update(['lib_category_id' => $this->lineItem->id]));
            }, LibDraftService::PERSONNEL],
            'another request' => [function () {
                AuditLogger::muted(fn () => ApprovalRequest::create([
                    'project_id' => $this->project->id, 'type' => 'disbursement', 'title' => 'Fund release: First tranche',
                    'amount' => 250000, 'requested_by' => $this->projectLeader->id,
                    'justification' => 'First release.', 'status' => 'pending',
                ]));
            }, LibDraftService::MONEY],
            'a released tranche' => [function () {
                $this->releaseFunds();
            }, LibDraftService::MONEY],
        ];
    }

    /** @dataProvider blockers */
    public function test_refused_once_anything_is_linked_by_the_same_check_as_replace(callable $link, string $reason): void
    {
        \Closure::bind($link, $this, static::class)();

        $state = $this->deleteState();
        $this->assertSame([true, false, LibDraftService::DELETE_MESSAGES[$reason]], [$state['shown'], $state['allowed'], $state['reason']]);
        $audits = AuditTrail::count();
        $this->deleteJson($this->url())->assertStatus(422)->assertJsonPath('errors.lib.0', LibDraftService::DELETE_MESSAGES[$reason]);
        $this->assertSame([2, $audits], [$this->itemCount(), AuditTrail::count()]);

        // Replace says no for the same reason, in its own words.
        $file = UploadedFile::fake()->createWithContent('form-b.csv', "category,expense_group,item,quantity,rate\r\nMOOE,Utilities,Water,1,100\r\n");
        $this->post("{$this->url()}/import", ['file' => $file, 'mode' => 'replace'], ['Accept' => 'application/json'])->assertOk()
            ->assertJsonPath('replace.allowed', false)
            ->assertJsonPath('replace.reason', FormBImportService::REPLACE_MESSAGES[$reason]);
    }

    public function test_the_project_and_its_tables_stay(): void
    {
        $this->deleteJson($this->url())->assertOk();

        // Rows only: the project and the other project's line items are untouched.
        $this->assertNotNull(Project::find($this->project->id));
        $other = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->otherProject->id, 'category_type' => 'MOOE', 'line_item_name' => 'Paper', 'allocated_amount' => 100,
        ]));
        $this->assertNotNull(LibCategory::find($other->id));
        $this->assertTrue(\Illuminate\Support\Facades\Schema::hasTable('lib_categories'));
    }
}

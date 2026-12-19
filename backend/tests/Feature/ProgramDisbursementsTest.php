<?php

namespace Tests\Feature;

use App\Models\LibCategory;
use App\Services\AuditLogger;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * The Program Leader's List of disbursements (GET /api/program/disbursements):
 * every project in one read-only list, each row with its project; filters by
 * project, year, month or quarter; archived projects only when their year
 * (or the project) is chosen.
 */
class ProgramDisbursementsTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private LibCategory $otherLine;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        $this->otherLine = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->otherProject->id, 'category_type' => 'MOOE',
            'line_item_name' => 'Travel', 'allocated_amount' => 100000,
        ]));
    }

    public function test_the_program_leader_sees_every_project_with_its_code_and_title_and_the_total(): void
    {
        $this->expenseIn('verified', null, true, ['amount' => 1000, 'expense_date' => '2026-03-10', 'description' => 'Reagents']);
        $this->expenseIn('verified', null, true, ['amount' => 250.5, 'expense_date' => '2026-11-02', 'description' => 'Travel to Iligan',
            'project_id' => $this->otherProject->id, 'lib_category_id' => $this->otherLine->id]);
        // Not spent: not listed.
        $this->expenseIn('submitted', null, true, ['amount' => 999]);

        $data = $this->actingAs($this->programLeader)->getJson('/api/program/disbursements')->assertOk()->json();
        $this->assertSame(['Travel to Iligan', 'Reagents'], array_column($data['disbursements'], 'purpose'));
        $this->assertSame([$this->otherProject->code, $this->project->code], array_column(array_column($data['disbursements'], 'project'), 'code'));
        $this->assertSame($this->otherProject->title, $data['disbursements'][0]['project']['title']);
        $this->assertEquals(1250.5, $data['meta']['amount']);
        $this->assertSame(2, $data['meta']['count']);
        $this->assertEqualsCanonicalizing([$this->project->id, $this->otherProject->id], array_column($data['projects'], 'id'));
    }

    public function test_filters_by_project_year_month_and_quarter(): void
    {
        $this->expenseIn('verified', null, true, ['amount' => 1000, 'expense_date' => '2026-03-10']);
        $this->expenseIn('verified', null, true, ['amount' => 200, 'expense_date' => '2025-11-02',
            'project_id' => $this->otherProject->id, 'lib_category_id' => $this->otherLine->id]);
        $this->expenseIn('verified', null, true, ['amount' => 30, 'expense_date' => '2026-11-20',
            'project_id' => $this->otherProject->id, 'lib_category_id' => $this->otherLine->id]);
        $this->actingAs($this->programLeader);
        $amount = fn (string $query) => $this->getJson('/api/program/disbursements' . $query)->assertOk()->json('meta.amount');

        $this->assertEquals(230, $amount("?project={$this->otherProject->id}"));
        $this->assertEquals(1030, $amount('?year=2026'));
        $this->assertEquals(30, $amount("?project={$this->otherProject->id}&year=2026&quarter=4"));
        $this->assertEquals(1000, $amount('?year=2026&month=3'));
        $this->assertSame([2026, 2025], $this->getJson('/api/program/disbursements')->json('meta.years'));
        $this->getJson('/api/program/disbursements?month=3&quarter=1')->assertStatus(422);
        $this->getJson('/api/program/disbursements?project=999999')->assertStatus(422);
    }

    public function test_archived_projects_show_when_their_year_or_the_project_is_chosen(): void
    {
        $this->expenseIn('verified', null, true, ['amount' => 1000, 'expense_date' => '2026-03-10']);
        $this->expenseIn('verified', null, true, ['amount' => 200, 'expense_date' => '2025-11-02',
            'project_id' => $this->otherProject->id, 'lib_category_id' => $this->otherLine->id]);
        AuditLogger::muted(fn () => $this->otherProject->forceFill(['archived_at' => now()])->save());
        $this->actingAs($this->programLeader);

        $all = $this->getJson('/api/program/disbursements')->assertOk()->json();
        $this->assertEquals(1000, $all['meta']['amount']);
        // Its year is still offered.
        $this->assertSame([2026, 2025], $all['meta']['years']);
        $this->assertTrue(collect($all['projects'])->firstWhere('id', $this->otherProject->id)['archived']);

        $year = $this->getJson('/api/program/disbursements?year=2025')->json();
        $this->assertEquals(200, $year['meta']['amount']);
        $this->assertTrue($year['disbursements'][0]['project']['archived']);
        $this->assertEquals(200, $this->getJson("/api/program/disbursements?project={$this->otherProject->id}")->json('meta.amount'));
    }

    public function test_only_the_program_leader_opens_it(): void
    {
        foreach ([$this->projectLeader, $this->assistant, $this->finance, $this->researcher] as $user) {
            $this->actingAs($user)->getJson('/api/program/disbursements')->assertForbidden();
        }
        // The project list stays as it was, rows now carry their project id.
        $this->expenseIn('verified', null, true, ['amount' => 1000]);
        $rows = $this->actingAs($this->projectLeader)->getJson("/api/projects/{$this->project->id}/disbursements")->assertOk()->json('disbursements');
        $this->assertSame($this->project->id, $rows[0]['project_id']);
    }
}

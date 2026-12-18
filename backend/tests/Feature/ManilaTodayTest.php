<?php

namespace Tests\Feature;

use App\Models\ProjectReport;
use App\Services\AuditLogger;
use App\Support\ManilaClock;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Notification;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * "Today" is the Philippine calendar day (ManilaClock), not the UTC one.
 * The clock is set to 2026-12-01 07:30 in Manila, which is still
 * 2026-11-30 23:30 in UTC (the app timezone): a new day and a new month in
 * Manila, the old ones in UTC. WF-001 runs 2026-01-01 .. 2026-12-31.
 */
class ManilaTodayTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        Notification::fake();
        $this->buildWorkflowFixtures();
        Carbon::setTestNow(Carbon::parse('2026-11-30 23:30:00', 'UTC'));
    }

    public function test_the_clock_is_manila_while_the_app_stays_utc(): void
    {
        $this->assertSame('UTC', config('app.timezone'));
        $this->assertSame('2026-11-30', now()->toDateString());
        $this->assertSame('2026-12-01', ManilaClock::todayString());
        $this->assertSame('2026-12-01 00:00:00', ManilaClock::today()->toDateTimeString());
        $this->assertSame('UTC', ManilaClock::today()->timezoneName);
        $this->assertSame('2026-12-01 07:30 PHT', ManilaClock::stamp());
    }

    public function test_a_termination_dated_today_in_manila_is_accepted(): void
    {
        $this->actingAs($this->programLeader);
        $url = "/api/program/projects/{$this->project->id}/terminate";

        // Tomorrow in Manila is still the future.
        $this->postJson($url, ['terminated_at' => '2026-12-02', 'reason' => 'Funder withdrew'])
            ->assertStatus(422)
            ->assertJsonPath('errors.terminated_at.0', 'The termination date cannot be in the future.');

        // Today in Manila (tomorrow in UTC) is allowed.
        $this->postJson($url, ['terminated_at' => '2026-12-01', 'reason' => 'Funder withdrew'])->assertOk();
        $this->assertSame('2026-12-01', $this->project->fresh()->terminated_at->toDateString());
    }

    public function test_the_projects_export_shows_manila_time(): void
    {
        $response = $this->actingAs($this->programLeader)
            ->get('/api/program/projects/export')
            ->assertOk();

        $this->assertStringContainsString('program-projects-20261201.csv', $response->headers->get('Content-Disposition'));
        $rows = array_map('str_getcsv', explode("\r\n", substr($response->getContent(), 3)));
        $this->assertSame('Generated 2026-12-01 07:30 PHT · All funders', $rows[1][0]);
    }

    public function test_a_report_due_yesterday_in_manila_is_overdue(): void
    {
        $report = AuditLogger::muted(fn () => ProjectReport::create([
            'project_id' => $this->project->id, 'type' => 'progress', 'title' => 'November progress report',
            'due_date' => '2026-11-30',
        ]));
        $dueToday = AuditLogger::muted(fn () => ProjectReport::create([
            'project_id' => $this->project->id, 'type' => 'financial', 'title' => 'Financial report',
            'due_date' => '2026-12-01',
        ]));

        $this->assertTrue($report->fresh()->isOverdue());
        $this->assertFalse($dueToday->fresh()->isOverdue());

        $row = collect($this->actingAs($this->programLeader)->getJson('/api/program/overview')->assertOk()->json('projects'))
            ->firstWhere('id', $this->project->id);
        $this->assertSame('Late', $row['report_status']);
    }

    public function test_the_dashboard_current_month_is_the_manila_month(): void
    {
        $months = collect($this->actingAs($this->programLeader)->getJson('/api/program/overview')->assertOk()->json('monthly_expenses'))
            ->keyBy('month');

        $this->assertCount(12, $months);
        $this->assertFalse($months['2026-12']['is_future']);
        $this->assertNotNull($months['2026-12']['amount']);
        $this->assertFalse($months['2026-11']['is_future']);
    }
}

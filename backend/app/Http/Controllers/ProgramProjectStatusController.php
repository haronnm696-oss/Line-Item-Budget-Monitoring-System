<?php

namespace App\Http\Controllers;

use App\Models\Project;
use App\Rules\DateInRange;
use App\Services\ProjectArchiveService;
use App\Services\ProjectLifecycleService;
use App\Support\ManilaClock;
use Illuminate\Http\Request;

/**
 * The project page's "Project status" card (Program Leader routes only,
 * role.program-leader): record a no-cost extension, mark completed,
 * terminate, reopen. Rules: ProjectLifecycleService.
 */
class ProgramProjectStatusController extends Controller
{
    public function __construct(private ProjectLifecycleService $lifecycle)
    {
    }

    /** GET /api/program/projects/{project}/status */
    public function show(Project $project)
    {
        return response()->json(['lifecycle' => $this->lifecycle->summary($project)]);
    }

    /** POST /api/program/projects/{project}/extension (end_date, reference, file?) */
    public function extend(Request $request, Project $project)
    {
        $data = $request->validate([
            'end_date' => ['bail', 'required', new DateInRange(), 'date'],
            'reference' => ['required', 'string', 'max:255'],
            'file' => array_merge(['nullable'], array_values(array_diff(DocumentController::fileRules(), ['required']))),
        ], DocumentController::fileMessages() + [
            'end_date.required' => 'Enter the new end date.',
            'reference.required' => 'Enter the reference (e.g. the funder letter number).',
        ]);

        $project = $this->lifecycle->recordExtension($project, $data, $request->file('file'), $request->user());

        return $this->respond($project, 'Extension recorded. The project now ends on ' . $project->extended_end_date->format('M j, Y') . '.');
    }

    /** POST /api/program/projects/{project}/complete */
    public function complete(Request $request, Project $project)
    {
        $project = $this->lifecycle->markCompleted($project, $request->user());

        return $this->respond($project, 'Project marked completed.');
    }

    /** POST /api/program/projects/{project}/terminate (terminated_at, reason, reference?, file?) */
    public function terminate(Request $request, Project $project)
    {
        $data = $request->validate([
            'terminated_at' => ['bail', 'required', new DateInRange(), 'date', 'before_or_equal:' . ManilaClock::todayString()],
            'reason' => ['required', 'string', 'max:2000'],
            'reference' => ['nullable', 'string', 'max:255'],
            'file' => array_merge(['nullable'], array_values(array_diff(DocumentController::fileRules(), ['required']))),
        ], DocumentController::fileMessages() + [
            'terminated_at.required' => 'Enter the termination date.',
            'terminated_at.before_or_equal' => 'The termination date cannot be in the future.',
            'reason.required' => 'Enter the reason for terminating the project.',
        ]);

        $project = $this->lifecycle->terminate($project, $data, $request->file('file'), $request->user());

        return $this->respond($project, 'Project terminated.');
    }

    /** POST /api/program/projects/{project}/reopen (reason) */
    public function reopen(Request $request, Project $project)
    {
        $data = $request->validate([
            'reason' => ['required', 'string', 'max:2000'],
        ], [
            'reason.required' => 'Enter the reason for reopening the project.',
        ]);

        $project = $this->lifecycle->reopen($project, $data['reason'], $request->user());

        return $this->respond($project, 'Project reopened.');
    }

    /**
     * POST /api/program/projects/{project}/archive (reason?)
     * Completed or Terminated only, nothing pending (ProjectArchiveService).
     */
    public function archive(Request $request, Project $project, ProjectArchiveService $archive)
    {
        $data = $request->validate([
            'reason' => ['nullable', 'string', 'max:2000'],
        ]);

        $project = $archive->archive($project, (string) ($data['reason'] ?? ''), $request->user());

        return $this->respond($project, 'Project archived. It is read-only and listed under Archived.');
    }

    /** POST /api/program/projects/{project}/restore (reason?) — the one write an archived project accepts. */
    public function restore(Request $request, Project $project, ProjectArchiveService $archive)
    {
        $data = $request->validate([
            'reason' => ['nullable', 'string', 'max:2000'],
        ]);

        $project = $archive->restore($project, (string) ($data['reason'] ?? ''), $request->user());

        return $this->respond($project, 'Project restored. It is back in the active lists.');
    }

    private function respond(Project $project, string $message)
    {
        return response()->json(['message' => $message, 'lifecycle' => $this->lifecycle->summary($project->fresh())]);
    }
}

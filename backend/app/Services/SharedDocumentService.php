<?php

namespace App\Services;

use App\Http\Controllers\DocumentController;
use App\Models\Document;
use App\Models\Project;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use App\Support\RecordLinks;
use Illuminate\Http\UploadedFile;

/**
 * "Add document" on the Documents page: the Research Assistants and the
 * Project Leader of a project share files that belong to no single record.
 * Each file is attached to the project itself with one of
 * Document::SHARED_TYPES (never a Program Leader project document type), so
 * it never shows among the MOA and Forms (ProjectDocumentService). Same
 * storage, 5 MB limit and duplicate check as every other document
 * (DocumentController::attach), one audit entry.
 *
 * The other side is told: the Project Leader when a Research Assistant
 * uploads, the Research Assistants when the Project Leader does. Only the
 * person who uploaded a file deletes it (DELETE /api/documents/{id}).
 */
class SharedDocumentService
{
    use RunsWorkflow;

    public const UPLOADERS = ['research-assistant', 'project-leader'];

    public const LABELS = [
        'receipt' => 'Receipt',
        'invoice' => 'Invoice',
        'quotation' => 'Quotation',
        'report' => 'Report',
        'letter' => 'Letter or memo',
        'supporting' => 'Supporting document',
    ];

    /** 403 unless the user is a Research Assistant or the Project Leader of the project. */
    public function requireUploader(Project $project, User $actor): void
    {
        $this->requireRole($project, $actor, self::UPLOADERS, 'Only the Research Assistants and the Project Leader of this project can add documents here.');
    }

    public function upload(Project $project, UploadedFile $file, string $type, User $actor): Document
    {
        $this->requireUploader($project, $actor);

        $document = AuditLogger::transaction(fn () => DocumentController::attach($project, $file, $type, $actor));
        $this->notifyOtherSide($project, $document, $actor);

        return $document;
    }

    private function notifyOtherSide(Project $project, Document $document, User $actor): void
    {
        // A Project Leader's file goes to the Research Assistants; a Research Assistant's to the Project Leader.
        $leader = $actor->hasRoleOn($project, 'project-leader');
        $recipients = $this->projectMembers((int) $project->id, $leader ? 'research-assistant' : 'project-leader');
        $who = $leader ? 'Project Leader' : 'Research Assistant';

        $this->notifyUsers($recipients, new WorkflowNotification([
            'kind' => 'document',
            'event' => 'uploaded',
            'title' => 'Document uploaded',
            'message' => "{$actor->name} ({$who}) uploaded {$document->file_name} (" . (self::LABELS[$document->document_type] ?? $document->document_type) . ').',
            'document_id' => $document->id,
            'project_id' => $project->id,
            'project' => $project->title,
            'actor' => $actor->name,
            'reason' => null,
            'link' => RecordLinks::document((int) $project->id, (int) $document->id),
        ]), $actor);
    }

    protected function stageLabels(): array
    {
        return [];
    }

    protected function noun(): string
    {
        return 'document';
    }
}

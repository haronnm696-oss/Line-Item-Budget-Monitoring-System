<?php

namespace App\Services;

use App\Models\Document;
use App\Models\Expense;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\ProjectUser;
use App\Models\PurchaseRequest;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use App\Support\RecordLinks;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Validation\ValidationException;

/**
 * The Project Leader's review of the files a Research Assistant uploads to
 * a purchase request, payroll batch or expense, or with "Add document":
 *
 *   new  --Mark reviewed-->  reviewed
 *   new / reviewed  --Return with note (required)-->  returned
 *   returned  --Mark reviewed-->  reviewed
 *
 * A file uploaded again (the replacement) is a new document: "New". A
 * document from before the review (review_status NULL) counts as reviewed.
 *
 * Information only: it never holds up routing or the check (a quotation is
 * still all that routing needs, reviewed or not). Only the Project Leader
 * of the project reviews, never their own upload; one audit entry each
 * (document_reviewed / document_returned); the uploader is told when a file
 * is returned. The sidebar badge counts the "New" ones (newCount).
 */
class DocumentReviewService
{
    use RunsWorkflow;

    /** Records whose files are reviewed (a project's "Add document" files too). */
    private const RECORDS = [Expense::class, PayrollBatch::class, PurchaseRequest::class];

    public const NOTE_REQUIRED = 'Write a note for the Research Assistant: what to fix or replace.';

    /** The Research Assistants of a project (user ids): whose uploads are reviewed. */
    public static function assistantIds(int $projectId): array
    {
        return ProjectUser::query()
            ->where('project_id', $projectId)
            ->whereHas('role', fn ($q) => $q->where('slug', 'research-assistant'))
            ->pluck('user_id')
            ->map(fn ($id) => (int) $id)
            ->unique()
            ->values()
            ->all();
    }

    /** A file of a purchase request, payroll batch or expense, or an "Add document" file. */
    public static function onReviewedRecord(Document $document): bool
    {
        foreach (self::RECORDS as $class) {
            if ($document->documentable_type === (new $class())->getMorphClass()) {
                return true;
            }
        }

        return $document->documentable_type === (new Project())->getMorphClass()
            && in_array($document->document_type, Document::SHARED_TYPES, true);
    }

    /** Reviewed by the Project Leader: such a file, uploaded by a Research Assistant of the project. */
    public static function reviewable(Document $document, array $assistantIds): bool
    {
        return self::onReviewedRecord($document) && in_array((int) $document->uploaded_by, $assistantIds, true);
    }

    /**
     * The `review` part of a document row (null when the file is not
     * reviewed), and whether this viewer may review it.
     *
     * @return array{review: array<string, mixed>|null, can_review: bool}
     */
    public static function payload(Document $document, array $assistantIds, ?User $viewer, ?Project $project): array
    {
        if (! self::reviewable($document, $assistantIds)) {
            return ['review' => null, 'can_review' => false];
        }
        $status = $document->reviewStatus();
        $leads = $viewer && $project && ! $project->isArchived() && $viewer->hasRoleOn($project, 'project-leader');

        return [
            'review' => [
                'status' => $status,
                'label' => Document::REVIEW_LABELS[$status],
                'note' => $status === Document::REVIEW_RETURNED ? $document->review_note : null,
                'reviewed_by' => $document->reviewer?->name,
                'reviewed_at' => $document->reviewed_at?->toIso8601String(),
            ],
            'can_review' => $leads && (int) $document->uploaded_by !== (int) $viewer->id,
        ];
    }

    /** Files of the project's Research Assistants still "New" (the Project Leader's Documents badge). */
    public function newCount(Project $project): int
    {
        $assistants = self::assistantIds((int) $project->id);
        if ($assistants === []) {
            return 0;
        }

        return Document::query()
            ->where('review_status', Document::REVIEW_NEW)
            ->whereIn('uploaded_by', $assistants)
            ->where(function ($q) use ($project) {
                foreach (self::RECORDS as $class) {
                    $ids = $class::query()->where('project_id', $project->id)->select('id');
                    $q->orWhere(fn ($one) => $one->where('documentable_type', (new $class())->getMorphClass())->whereIn('documentable_id', $ids));
                }
                $q->orWhere(fn ($one) => $one->where('documentable_type', $project->getMorphClass())
                    ->where('documentable_id', $project->id)
                    ->whereIn('document_type', Document::SHARED_TYPES));
            })
            ->count();
    }

    /**
     * The status a new upload to $record starts with: "New" for a Research
     * Assistant's file on a reviewed record, else none (not reviewed).
     */
    public static function initialStatus(Model $record, string $documentType, User $uploader): ?string
    {
        $probe = new Document(['documentable_type' => $record->getMorphClass(), 'document_type' => $documentType]);
        $projectId = AuditLogger::projectIdOf($record);
        if (! $projectId || ! self::onReviewedRecord($probe)) {
            return null;
        }

        return $uploader->hasRoleOn($projectId, 'research-assistant') ? Document::REVIEW_NEW : null;
    }

    /** Mark reviewed, or return with a note (required). */
    public function review(Document $document, string $status, ?string $note, User $actor): Document
    {
        $project = Project::find($document->projectId());
        $this->requireRole($project, $actor, ['project-leader'], 'Only the Project Leader of this project can review documents.');
        $this->requireNotSame($document->uploaded_by, $actor, 'You cannot review a document you uploaded.');
        if (! self::reviewable($document, self::assistantIds((int) $project->id))) {
            throw ValidationException::withMessages(['document' => ['Only the files the Research Assistants upload are reviewed.']]);
        }

        $note = trim((string) $note);
        if ($status === Document::REVIEW_RETURNED && $note === '') {
            throw ValidationException::withMessages(['note' => [self::NOTE_REQUIRED]]);
        }

        $document = AuditLogger::transaction(function () use ($document, $status, $note, $actor) {
            $locked = $this->lockRecord($document);
            if ($locked->reviewStatus() === $status && $status === Document::REVIEW_REVIEWED) {
                throw ValidationException::withMessages(['document' => ['This document is already marked reviewed.']]);
            }

            $fields = ['review_status', 'reviewed_by', 'reviewed_at', 'review_note'];
            $old = $locked->only($fields);
            $locked->update([
                'review_status' => $status,
                'reviewed_by' => $actor->id,
                'reviewed_at' => now(),
                'review_note' => $status === Document::REVIEW_RETURNED ? $note : null,
            ]);
            $fresh = $locked->fresh();
            $new = $fresh->only($fields);
            $new['reviewed_at'] = $fresh->reviewed_at?->toIso8601String();

            // The document has no project_id column: the entry carries its record's project.
            $context = ['project_id' => $fresh->projectId(), 'file_name' => $fresh->file_name];
            AuditLogger::write(
                $status === Document::REVIEW_RETURNED ? 'document_returned' : 'document_reviewed',
                $fresh,
                $old + $context,
                $new + $context,
                $actor,
                $status === Document::REVIEW_RETURNED ? $note : null
            );

            return $fresh;
        });

        if ($status === Document::REVIEW_RETURNED) {
            $this->notifyUsers($this->activeUser($document->uploaded_by), new WorkflowNotification([
                'kind' => 'document',
                'event' => 'returned',
                'title' => 'Document returned',
                'message' => "{$actor->name} (Project Leader) returned {$document->file_name}: {$note} Upload a corrected file; it does not hold up the routing.",
                'document_id' => $document->id,
                'project_id' => $project->id,
                'project' => $project->title,
                'actor' => $actor->name,
                'reason' => $note,
                'link' => RecordLinks::document((int) $project->id, (int) $document->id),
            ]), $actor);
        }

        return $document->load(['uploader', 'reviewer']);
    }

    protected function stageLabels(): array
    {
        return Document::REVIEW_LABELS;
    }

    protected function noun(): string
    {
        return 'document';
    }
}

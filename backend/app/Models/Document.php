<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\MorphTo;
use Illuminate\Database\Eloquent\SoftDeletes;

/** A file attached to a record (the paper's ERD "Documents" entity). */
class Document extends Model
{
    public const TYPE_RECEIPT = 'receipt';

    public const TYPES = ['receipt', 'invoice', 'quotation', 'payroll_file', 'other'];

    /**
     * Types of a file the Research Assistant or Project Leader adds with "Add
     * document" (attached to the project, not to a record). None of them is
     * a Program Leader project document type (Project::DOCUMENT_TYPES), so
     * the two lists never mix.
     */
    public const SHARED_TYPES = ['receipt', 'invoice', 'quotation', 'report', 'letter', 'supporting'];

    protected $fillable = [
        'documentable_type', 'documentable_id', 'uploaded_by', 'document_type',
        'file_name', 'file_path', 'disk', 'size', 'mime', 'uploaded_at', 'file_missing_at',
    ];

    protected $casts = [
        'size' => 'integer',
        'uploaded_at' => 'datetime',
        'file_missing_at' => 'datetime',
    ];

    public function documentable(): MorphTo
    {
        return $this->morphTo();
    }

    public function uploader(): BelongsTo
    {
        return $this->belongsTo(User::class, 'uploaded_by');
    }

    /**
     * The project the attached record belongs to (for access checks and the
     * audit log), also when that record was soft-deleted.
     */
    public function projectId(): ?int
    {
        $class = $this->documentable_type;
        if (! $class || ! class_exists($class)) {
            return null;
        }
        // A project document is attached to the project itself.
        if (is_a($class, Project::class, true)) {
            return (int) $this->documentable_id;
        }

        $query = $class::query();
        if (in_array(SoftDeletes::class, class_uses_recursive($class), true)) {
            $query->withTrashed();
        }

        $projectId = $query->whereKey($this->documentable_id)->value('project_id');

        return $projectId !== null ? (int) $projectId : null;
    }
}

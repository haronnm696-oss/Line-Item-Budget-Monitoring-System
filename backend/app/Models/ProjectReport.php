<?php

namespace App\Models;

use App\Support\ManilaClock;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class ProjectReport extends Model
{
    public const TYPES = [
        'progress' => 'Progress report',
        'terminal' => 'Terminal report',
        'financial' => 'Financial report',
    ];

    protected $fillable = [
        'project_id', 'type', 'title', 'due_date', 'submitted_at', 'document_path',
    ];

    protected $casts = [
        'due_date' => 'date',
        'submitted_at' => 'date',
    ];

    public function project(): BelongsTo
    {
        return $this->belongsTo(Project::class);
    }

    public function typeLabel(): string
    {
        return self::TYPES[$this->type] ?? ucfirst($this->type);
    }

    /** Due before today in Manila and not yet submitted. */
    public function isOverdue(): bool
    {
        return $this->submitted_at === null && (bool) $this->due_date?->isBefore(ManilaClock::today());
    }
}

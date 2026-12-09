<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\MorphTo;

/**
 * One office reached by a purchase request or payroll batch on its routing
 * (DisbursementRoutingService): the office, the date it received the
 * document, and who recorded it. `round` is the routing it belongs to; steps
 * of earlier rounds (before the record was sent back to draft) are history.
 */
class RoutingStep extends Model
{
    public const OP = 'OP';
    public const OVCRED = 'OVCRED';
    public const BUDGET = 'BUDGET';
    public const ACCOUNTING = 'ACCOUNTING';
    public const CASHIER = 'CASHIER';

    /** Display names of the offices. */
    public const OFFICE_LABELS = [
        self::OP => 'Office of the President',
        self::OVCRED => 'OVCRED',
        self::BUDGET => 'Budget Office',
        self::ACCOUNTING => 'Accounting Office',
        self::CASHIER => 'Cashier',
    ];

    protected $fillable = [
        'project_id', 'routable_type', 'routable_id', 'round', 'office', 'sequence', 'received_at', 'recorded_by', 'remarks',
    ];

    protected $casts = [
        'round' => 'integer',
        'sequence' => 'integer',
        'received_at' => 'date:Y-m-d',
    ];

    public function routable(): MorphTo
    {
        return $this->morphTo();
    }

    public function project(): BelongsTo
    {
        return $this->belongsTo(Project::class);
    }

    public function recordedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'recorded_by');
    }

    public static function officeLabel(?string $office): ?string
    {
        return $office === null ? null : (self::OFFICE_LABELS[$office] ?? $office);
    }
}

<?php

namespace App\Models;

use App\Models\Contracts\HasDocuments;
use App\Support\SequentialReference;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\MorphMany;

/**
 * One project's payroll for one pay period: one or more consecutive months
 * (pay_year / pay_month = the first, period_end_* = the last; null = one
 * month). Periods of one project never overlap. Submit, approve / return and
 * verify / reject act on the whole batch; its rows (Payroll) can be edited
 * only while the batch is draft or returned. Payroll files attach here.
 */
class PayrollBatch extends Model implements HasDocuments
{
    public const EDITABLE = ['draft', 'returned'];

    protected $fillable = [
        'project_id', 'pay_year', 'pay_month', 'period_end_year', 'period_end_month', 'prepared_by',
        'workflow_status', 'submitted_at', 'submitted_by', 'pl_reviewed_by', 'pl_reviewed_at',
        'verified_by', 'verified_at', 'return_reason', 'approval_request_id',
        'current_office', 'routing_round', 'routed_at', 'check_no', 'date_issued', 'issued_by', 'issued_at',
        'cancelled_at', 'cancelled_by', 'cancel_reason',
    ];

    /** Routing (DisbursementRoutingService): on its way through the offices, not yet spent. */
    public const ROUTING = 'routing';

    /** The check was issued: spent through its expenses (one per PS line item), not through its rows. */
    public const PAID = 'paid';

    public const CANCELLED = 'cancelled';

    protected $casts = [
        'routing_round' => 'integer',
        'routed_at' => 'datetime',
        'date_issued' => 'date:Y-m-d',
        'issued_at' => 'datetime',
        'cancelled_at' => 'datetime',
        'pay_year' => 'integer',
        'pay_month' => 'integer',
        'period_end_year' => 'integer',
        'period_end_month' => 'integer',
        'submitted_at' => 'datetime',
        'pl_reviewed_at' => 'datetime',
        'verified_at' => 'datetime',
    ];

    public function project(): BelongsTo
    {
        return $this->belongsTo(Project::class);
    }

    public function rows(): HasMany
    {
        return $this->hasMany(Payroll::class);
    }

    public function preparedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'prepared_by');
    }

    public function submittedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'submitted_by');
    }

    /** Who prepared it (older batches: who submitted it), or null. */
    public function makerId(): ?int
    {
        $id = $this->prepared_by ?? $this->submitted_by;

        return $id === null ? null : (int) $id;
    }

    /**
     * The Research Assistant who prepared it: only they edit, cancel or route
     * it (every Research Assistant of the project sees it). An older batch
     * with no maker recorded is open to any of them.
     */
    public function madeBy(User $user): bool
    {
        return in_array((int) $user->id, array_filter([(int) $this->prepared_by, (int) $this->submitted_by]), true)
            || $this->makerId() === null;
    }

    public function plReviewedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'pl_reviewed_by');
    }

    public function verifiedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'verified_by');
    }

    /** The latest escalation of a step to the Program Leader, if any. */
    public function approvalRequest(): BelongsTo
    {
        return $this->belongsTo(ApprovalRequest::class);
    }

    /** The pending escalation (approve or verify step), if any. */
    public function pendingEscalation(): ?ApprovalRequest
    {
        $approval = $this->approvalRequest;

        return $approval && $approval->isPending() ? $approval : null;
    }

    /** People paid in this batch. */
    public function paidUserIds(): array
    {
        return $this->rows()->pluck('personnel_id')->map(fn ($id) => (int) $id)->unique()->values()->all();
    }

    public function documents(): MorphMany
    {
        return $this->morphMany(Document::class, 'documentable');
    }

    /** Every routing step of every round (oldest first). */
    public function routingSteps(): MorphMany
    {
        return $this->morphMany(RoutingStep::class, 'routable')->orderBy('round')->orderBy('sequence')->orderBy('id');
    }

    /** The expenses its check created (one per PS line item). */
    public function expenses(): HasMany
    {
        return $this->hasMany(Expense::class);
    }

    public function issuedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'issued_by');
    }

    public function isEditable(): bool
    {
        return in_array($this->workflow_status, self::EDITABLE, true);
    }

    /** "2026-11": the first month of the period (links and ?month=). */
    public function monthKey(): string
    {
        return sprintf('%04d-%02d', $this->pay_year, $this->pay_month);
    }

    /** The first month of the period, day 1. */
    public function periodStart(): Carbon
    {
        return Carbon::create($this->pay_year, $this->pay_month, 1)->startOfDay();
    }

    /** The last month of the period, day 1 (the first month for a one-month batch). */
    public function periodEnd(): Carbon
    {
        return $this->period_end_year && $this->period_end_month
            ? Carbon::create($this->period_end_year, $this->period_end_month, 1)->startOfDay()
            : $this->periodStart();
    }

    /** Number of months in the period (1 for a one-month batch). */
    public function monthCount(): int
    {
        return self::monthsBetween($this->periodStart(), $this->periodEnd());
    }

    /** True when the period includes the given month. */
    public function coversMonth(int $year, int $month): bool
    {
        $key = $year * 12 + $month;

        return $key >= $this->pay_year * 12 + $this->pay_month
            && $key <= $this->periodEnd()->year * 12 + $this->periodEnd()->month;
    }

    /** True when the period shares a month with [$from, $to] (both day 1 of a month). */
    public function overlaps(Carbon $from, Carbon $to): bool
    {
        return $this->periodStart()->lte($to) && $this->periodEnd()->gte($from);
    }

    /** "November 2026", or "October to December 2025" / "November 2025 to January 2026". */
    public function monthLabel(): string
    {
        return self::periodLabel($this->periodStart(), $this->periodEnd());
    }

    /**
     * The reference users see: PAY-2026-001, numbered per project and year of
     * creation (SequentialReference). The pay period has its own label
     * (monthLabel). A batch not numbered yet falls back to its period:
     * "PAY-2026-11", or "PAY-2025-10-TO-2025-12" for a longer period.
     */
    public function reference(): string
    {
        return $this->reference_no
            ?: 'PAY-' . $this->monthKey() . ($this->monthCount() > 1 ? '-TO-' . $this->periodEnd()->format('Y-m') : '');
    }

    protected static function booted(): void
    {
        static::creating(fn (self $batch) => SequentialReference::assign($batch, SequentialReference::PAYROLL));
    }

    public static function periodLabel(Carbon $from, Carbon $to): string
    {
        if ($from->format('Y-m') === $to->format('Y-m')) {
            return $from->format('F Y');
        }

        return $from->year === $to->year
            ? $from->format('F') . ' to ' . $to->format('F Y')
            : $from->format('F Y') . ' to ' . $to->format('F Y');
    }

    /** Inclusive count of calendar months from $from to $to. */
    public static function monthsBetween(Carbon $from, Carbon $to): int
    {
        return ($to->year * 12 + $to->month) - ($from->year * 12 + $from->month) + 1;
    }

    /** Everyone who prepared or computed this payroll (the makers). */
    public function makerIds(): array
    {
        return collect([$this->prepared_by, $this->submitted_by])
            ->merge($this->rows()->pluck('computed_by'))
            ->filter()
            ->map(fn ($id) => (int) $id)
            ->unique()
            ->values()
            ->all();
    }

    public function documentRules(): array
    {
        return [
            'folder' => 'payroll-batches',
            // The payroll file is no longer uploaded (there is no upload
            // route); older files stay listed and downloadable.
            'types' => ['payroll_file', 'other'],
            'uploader_roles' => ['research-assistant'],
            'uploader_message' => 'Payroll files are no longer uploaded.',
            'open' => false,
            'closed_message' => 'Payroll files are no longer uploaded.',
            'locked' => in_array($this->workflow_status, ['verified', self::ROUTING, self::PAID], true),
            'locked_message' => 'Files of a payroll that is in routing, paid or verified cannot be deleted.',
        ];
    }
}

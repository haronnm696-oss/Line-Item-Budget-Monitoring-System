<?php

namespace App\Models;

use App\Models\Contracts\HasDocuments;
use App\Services\FormBReportService;
use App\Services\ProjectFinancialService;
use App\Support\ManilaClock;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\MorphMany;
use Illuminate\Database\Eloquent\SoftDeletes;

class Project extends Model implements HasDocuments
{
    use SoftDeletes;

    protected $fillable = [
        'code', 'title', 'description', 'funding_agency_id', 'funder_reference',
        'total_approved_budget', 'implementing_agency_counterpart',
        'funding_agency_amount', 'start_date', 'end_date', 'status',
        'monitoring_agency', 'implementing_agency_name',
        'reviewed_by_name', 'reviewed_by_position',
        'funds_certified_by_name', 'funds_certified_by_position',
        'recommending_approval_name', 'recommending_approval_position',
        'approved_by_name', 'approved_by_position',
        'moa_number', 'moa_date', 'rd_committee_approved_date', 'fund_source',
        'pr_requested_by_position',
        'pr_noted_by_name', 'pr_noted_by_position',
        'pr_approved_by_name', 'pr_approved_by_position',
        'lib_status', 'lib_submitted_at', 'lib_decided_at', 'lib_return_reason',
        'extended_end_date', 'extension_reference',
        'completed_at', 'completed_by',
        'terminated_at', 'terminated_by', 'termination_reason', 'termination_reference',
    ];

    /**
     * Project status lifecycle (ProjectLifecycleService). Planning, Ongoing,
     * Extended and For closeout are derived from the dates (the end date is
     * the extended end date when a no-cost extension is recorded); Completed
     * and Terminated are stored in `status` by the Program Leader.
     */
    public const STATUS_PLANNING = 'planning';
    public const STATUS_ONGOING = 'ongoing';
    public const STATUS_EXTENDED = 'extended';
    public const STATUS_FOR_CLOSEOUT = 'for_closeout';
    public const STATUS_COMPLETED = 'completed';
    public const STATUS_TERMINATED = 'terminated';

    public const STATUS_LABELS = [
        self::STATUS_PLANNING => 'Planning',
        self::STATUS_ONGOING => 'Ongoing',
        self::STATUS_EXTENDED => 'Extended',
        self::STATUS_FOR_CLOSEOUT => 'For closeout',
        self::STATUS_COMPLETED => 'Completed',
        self::STATUS_TERMINATED => 'Terminated',
    ];

    /** Stored by the Program Leader: the project is closed. */
    public const CLOSED_STATUSES = [self::STATUS_COMPLETED, self::STATUS_TERMINATED];

    /** No new spending is recorded in these statuses. */
    public const NO_SPENDING_STATUSES = [self::STATUS_FOR_CLOSEOUT, self::STATUS_COMPLETED, self::STATUS_TERMINATED];

    /** Refusal when something tries to delete a project that has financial records. */
    public const HAS_FINANCIAL_RECORDS = 'This project has financial records, so it cannot be deleted. Archive it instead.';

    /** Refusal for any change to an archived project (EnsureProjectWritable, ProjectArchiveService). */
    public const ARCHIVED_READ_ONLY = 'This project is archived; its records are read-only. The Program Leader can restore it.';

    protected static function booted(): void
    {
        // No project with financial records is ever deleted (soft or
        // forced): there is no Delete project action, and this stops any
        // other code path too. Archive hides a closed project instead.
        static::deleting(function (Project $project) {
            if ($project->hasFinancialRecords()) {
                throw new \LogicException(self::HAS_FINANCIAL_RECORDS);
            }
        });
    }

    /**
     * Any line item, release, expense, payroll, purchase request, budget
     * request or liquidation on the project.
     */
    public function hasFinancialRecords(): bool
    {
        foreach (['libCategories', 'tranches', 'expenses', 'payrolls', 'payrollBatches', 'purchaseRequests', 'approvalRequests', 'liquidations'] as $relation) {
            if ($this->{$relation}()->exists()) {
                return true;
            }
        }

        return false;
    }

    /** Archived by the Program Leader (ProjectArchiveService): hidden from active lists, read-only. */
    public function isArchived(): bool
    {
        return $this->archived_at !== null;
    }

    /** Projects that are not archived: every active list, switcher and dashboard. */
    public function scopeNotArchived($query)
    {
        return $query->whereNull($query->qualifyColumn('archived_at'));
    }

    public function scopeOnlyArchived($query)
    {
        return $query->whereNotNull($query->qualifyColumn('archived_at'));
    }

    public function archivedBy()
    {
        return $this->belongsTo(User::class, 'archived_by');
    }

    /** The end date in force: the extended end date when an extension is recorded. */
    public function currentEndDate(): ?\Carbon\Carbon
    {
        return $this->extended_end_date ?: $this->end_date;
    }

    /** Completed or Terminated (stored by the Program Leader). */
    public function isClosed(): bool
    {
        return in_array((string) $this->status, self::CLOSED_STATUSES, true);
    }

    /**
     * planning | ongoing | extended | for_closeout | completed | terminated.
     * The single rule every screen uses (ProjectFinancialService::derivedStatus).
     */
    public function lifecycleStatus(?\Carbon\Carbon $today = null): string
    {
        if ($this->isClosed()) {
            return (string) $this->status;
        }
        $today = ($today ?? ManilaClock::today())->copy()->startOfDay();

        if ($this->start_date && $this->start_date->greaterThan($today)) {
            return self::STATUS_PLANNING;
        }
        $end = $this->currentEndDate();
        if ($end && $end->lessThan($today)) {
            return self::STATUS_FOR_CLOSEOUT;
        }

        return $this->extended_end_date ? self::STATUS_EXTENDED : self::STATUS_ONGOING;
    }

    public static function statusLabel(string $status): string
    {
        return self::STATUS_LABELS[$status] ?? ucfirst(str_replace('_', ' ', $status));
    }

    /**
     * The status fields every project payload carries: label, key and the
     * one-line note ("Extended to Mar 31, 2027"), plus the end dates.
     *
     * @return array{status: string, status_key: string, status_note: ?string, extended_end_date: ?string, current_end_date: ?string}
     */
    public function statusFields(): array
    {
        $status = $this->lifecycleStatus();
        $note = null;
        if ($status === self::STATUS_EXTENDED) {
            $note = 'Extended to ' . $this->extended_end_date->format('M j, Y');
        } elseif ($status === self::STATUS_COMPLETED && $this->completed_at) {
            $note = 'Completed ' . $this->completed_at->format('M j, Y');
        } elseif ($status === self::STATUS_TERMINATED && $this->terminated_at) {
            $note = 'Terminated ' . $this->terminated_at->format('M j, Y');
        }

        return [
            'status' => self::statusLabel($status),
            'status_key' => $status,
            'status_note' => $note,
            'extended_end_date' => $this->extended_end_date?->toDateString(),
            'current_end_date' => $this->currentEndDate()?->toDateString(),
            // Archived (ProjectArchiveService): read-only, shown only where archived projects are listed.
            'archived' => $this->isArchived(),
            'archived_at' => $this->archived_at?->toIso8601String(),
        ];
    }

    public function completedBy()
    {
        return $this->belongsTo(User::class, 'completed_by');
    }

    public function terminatedBy()
    {
        return $this->belongsTo(User::class, 'terminated_by');
    }

    /**
     * LIB (Form B) approval status (LibApprovalService). The Project Leader
     * edits line items while Draft or Returned; Submitted waits for the
     * Program Leader; Approved is locked (changes only by realignment).
     */
    public const LIB_DRAFT = 'draft';
    public const LIB_SUBMITTED = 'submitted';
    public const LIB_APPROVED = 'approved';
    public const LIB_RETURNED = 'returned';

    public const LIB_STATUS_LABELS = [
        self::LIB_DRAFT => 'Draft',
        self::LIB_SUBMITTED => 'Submitted',
        self::LIB_APPROVED => 'Approved',
        self::LIB_RETURNED => 'Returned',
    ];

    /** The stored LIB status; a row read before the column existed counts as Approved. */
    public function libStatus(): string
    {
        return (string) ($this->lib_status ?: self::LIB_APPROVED);
    }

    public function libApproved(): bool
    {
        return $this->libStatus() === self::LIB_APPROVED;
    }

    /** Draft or Returned: the Project Leader may change the line items. */
    public function libEditable(): bool
    {
        return in_array($this->libStatus(), [self::LIB_DRAFT, self::LIB_RETURNED], true);
    }

    /**
     * Purchase request signatories: column prefix => printed label. The
     * Requested by name is always the project's Project Leader (only its
     * position is stored); the others have <prefix>_name and <prefix>_position.
     */
    public const PR_SIGNATORIES = [
        'pr_requested_by' => 'Requested by:',
        'pr_noted_by' => 'Noted by:',
        'pr_approved_by' => 'Approved by:',
    ];

    /** The optional "Printed on purchase requests" fields (Edit project details). */
    public static function purchaseRequestPrintFields(): array
    {
        $fields = [];
        foreach (array_keys(self::PR_SIGNATORIES) as $prefix) {
            if ($prefix !== 'pr_requested_by') {
                $fields[] = "{$prefix}_name";
            }
            $fields[] = "{$prefix}_position";
        }

        return $fields;
    }

    /** Optional fields from the Memorandum of Agreement (Program Leader). */
    public const MOA_FIELDS = ['moa_number', 'moa_date', 'rd_committee_approved_date', 'fund_source'];

    /** Project documents (Program Leader uploads; see documentRules()). */
    public const DOCUMENT_TYPES = ['moa', 'form_a', 'form_b', 'form_c', 'extension', 'termination', 'other'];

    /**
     * R&D Form B signatories: column prefix => printed label. Each has
     * optional <prefix>_name and <prefix>_position columns.
     */
    public const FORM_B_SIGNATORIES = [
        'reviewed_by' => 'Reviewed by:',
        'funds_certified_by' => 'Certified Funds Available:',
        'recommending_approval' => 'Recommending Approval:',
        'approved_by' => 'Approved:',
    ];

    /**
     * The optional printed Form B fields: Implementing Agency (blank = the
     * IMPLEMENTING_AGENCY setting), Monitoring Agency and the signatories.
     */
    public static function formBPrintFields(): array
    {
        $fields = ['implementing_agency_name', 'monitoring_agency'];
        foreach (array_keys(self::FORM_B_SIGNATORIES) as $prefix) {
            $fields[] = "{$prefix}_name";
            $fields[] = "{$prefix}_position";
        }

        return $fields;
    }

    protected $casts = [
        'start_date' => 'date',
        'end_date' => 'date',
        'moa_date' => 'date',
        'rd_committee_approved_date' => 'date',
        'lib_submitted_at' => 'datetime',
        'lib_decided_at' => 'datetime',
        'extended_end_date' => 'date',
        'completed_at' => 'datetime',
        'terminated_at' => 'date',
        'archived_at' => 'datetime',
        'total_approved_budget' => 'decimal:2',
        'implementing_agency_counterpart' => 'decimal:2',
        'funding_agency_amount' => 'decimal:2',
    ];

    /**
     * The MOA fields and the period in words ("Twelve (12) months", the same
     * wording as Form B), as shown under the project title.
     */
    public function agreement(): array
    {
        $text = fn ($value) => ($value = trim((string) $value)) === '' ? null : $value;

        return [
            'moa_number' => $text($this->moa_number),
            'moa_date' => $this->moa_date?->toDateString(),
            'rd_committee_approved_date' => $this->rd_committee_approved_date?->toDateString(),
            'fund_source' => $text($this->fund_source),
            'duration' => app(FormBReportService::class)->duration($this->start_date, $this->end_date) ?: null,
        ];
    }

    public function documents(): MorphMany
    {
        return $this->morphMany(Document::class, 'documentable');
    }

    /**
     * Project documents (MOA, Forms A, B, C, other). Uploaded and removed by
     * the Program Leader through /api/program routes only, so no project role
     * uploads here.
     */
    public function documentRules(): array
    {
        return [
            'folder' => 'projects',
            'types' => self::DOCUMENT_TYPES,
            'uploader_ids' => [],
            'uploader_message' => 'Only the Program Leader can upload project documents.',
            'open' => true,
            'closed_message' => '',
            'locked' => false,
            'locked_message' => '',
        ];
    }

    public function fundingAgency()
    {
        return $this->belongsTo(FundingAgency::class);
    }

    public function users()
    {
        return $this->belongsToMany(User::class, 'project_user')
            ->using(ProjectUser::class)
            ->withPivot('role_id', 'assigned_at')
            ->withTimestamps();
    }

    public function projectUsers()
    {
        return $this->hasMany(ProjectUser::class);
    }

    public function libCategories()
    {
        return $this->hasMany(LibCategory::class);
    }

    public function expenses()
    {
        return $this->hasMany(Expense::class);
    }

    public function payrolls()
    {
        return $this->hasMany(Payroll::class);
    }

    public function purchaseRequests()
    {
        return $this->hasMany(PurchaseRequest::class);
    }

    public function payrollBatches()
    {
        return $this->hasMany(PayrollBatch::class);
    }

    public function tranches()
    {
        return $this->hasMany(ProjectTranche::class)->orderBy('sequence');
    }

    public function approvalRequests()
    {
        return $this->hasMany(ApprovalRequest::class);
    }

    public function liquidations()
    {
        return $this->hasMany(Liquidation::class);
    }

    public function reports()
    {
        return $this->hasMany(ProjectReport::class);
    }

    /** The team appointed by Special Order, paid honoraria through payroll (PersonnelService). */
    public function personnel()
    {
        return $this->hasMany(ProjectPersonnel::class);
    }

    /** Users holding a specific role slug on this project (e.g. all Project Leaders). */
    public function usersWithRole(string $roleSlug)
    {
        return $this->users()->whereHas('projectUsers', function ($q) use ($roleSlug) {
            $q->where('project_id', $this->id)
              ->whereHas('role', fn ($r) => $r->where('slug', $roleSlug));
        });
    }

    /** Total allocated across all LIB line items, optionally filtered by PS/MOOE. */
    public function totalAllocated(?string $categoryType = null): float
    {
        return (float) $this->libCategories()
            ->when($categoryType, fn ($q) => $q->where('category_type', $categoryType))
            ->sum('allocated_amount');
    }

    /**
     * Total spent = verified expenses + verified payroll (the same rule as
     * ProjectFinancialService), optionally by PS/MOOE.
     */
    public function totalSpent(?string $categoryType = null): float
    {
        $byType = function ($q) use ($categoryType) {
            if ($categoryType) {
                $q->where('category_type', $categoryType);
            }
        };

        return round((float) $this->expenses()
            ->tap(fn ($query) => ProjectFinancialService::onlySpent($query))
            ->whereHas('libCategory', $byType)
            ->sum('amount')
            + (float) $this->payrolls()
                ->tap(fn ($query) => ProjectFinancialService::onlySpentPayroll($query))
                ->whereHas('libCategory', $byType)
                ->sum('gross_pay'), 2);
    }

    public function totalRemaining(?string $categoryType = null): float
    {
        return $this->totalAllocated($categoryType) - $this->totalSpent($categoryType);
    }
}

<?php

namespace App\Models;

use App\Models\Contracts\HasDocuments;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\MorphMany;
use Illuminate\Database\Eloquent\SoftDeletes;

class Expense extends Model implements HasDocuments
{
    use SoftDeletes;

    /** workflow_status -> the existing status enum ('verified' is the only spent status). */
    public const STATUS_FOR_WORKFLOW = [
        'draft' => 'pending',
        'submitted' => 'pending',
        'endorsed' => 'pending',
        'returned' => 'rejected',
        'verified' => 'verified',
        // An older draft or returned expense after manual expenses ended:
        // never counted, still listed (RoutingConversionService).
        'archived' => 'rejected',
    ];

    /** status -> workflow_status for rows written with a status only. */
    public const WORKFLOW_FOR_STATUS = [
        'pending' => 'submitted',
        'verified' => 'verified',
        'rejected' => 'returned',
    ];

    /** Funder by default; implementing_agency draws on the counterpart share. */
    protected $attributes = ['funding_source' => 'funder', 'source' => 'manual'];

    protected $fillable = [
        'project_id', 'lib_category_id', 'funding_source', 'purchase_request_id', 'recorded_by', 'verified_by',
        'reference_no', 'payee', 'description', 'amount', 'expense_date',
        'attachment_path', 'status', 'remarks', 'verified_at',
        'workflow_status', 'submitted_at', 'pl_reviewed_by', 'pl_reviewed_at', 'return_reason',
        'approval_request_id',
        'source', 'check_no', 'date_issued', 'payroll_batch_id',
    ];

    /** Archived: an older draft or returned expense (not counted, still listed). */
    public const ARCHIVED = 'archived';

    /** Recorded by hand (every expense before routing). */
    public const SOURCE_MANUAL = 'manual';
    /** Created when the check of a purchase request was issued. */
    public const SOURCE_PURCHASE_REQUEST = 'purchase_request';
    /** Created when the check of a payroll batch was issued (one per PS line item). */
    public const SOURCE_PAYROLL = 'payroll';

    protected $casts = [
        'amount' => 'decimal:2',
        'date_issued' => 'date:Y-m-d',
        'payroll_batch_id' => 'integer',
        'purchase_request_id' => 'integer',
        'expense_date' => 'date',
        'verified_at' => 'datetime',
        'submitted_at' => 'datetime',
        'pl_reviewed_at' => 'datetime',
    ];

    protected static function booted(): void
    {
        // Rows written with a status only (seeders, older code) get the
        // matching workflow status, so the two never disagree.
        static::saving(function (self $expense) {
            if ($expense->workflow_status === null) {
                $expense->workflow_status = self::WORKFLOW_FOR_STATUS[$expense->status ?? 'pending'] ?? 'submitted';
            }
        });
    }

    public function project()
    {
        return $this->belongsTo(Project::class);
    }

    public function libCategory()
    {
        return $this->belongsTo(LibCategory::class);
    }

    /** The paid payroll batch this expense comes from (source = payroll). */
    public function payrollBatch()
    {
        return $this->belongsTo(PayrollBatch::class);
    }

    /** The latest (older) escalation of the verify step to the Program Leader. */
    public function approvalRequest()
    {
        return $this->belongsTo(ApprovalRequest::class);
    }

    public function recordedBy()
    {
        return $this->belongsTo(User::class, 'recorded_by');
    }

    public function verifiedBy()
    {
        return $this->belongsTo(User::class, 'verified_by');
    }

    public function plReviewedBy()
    {
        return $this->belongsTo(User::class, 'pl_reviewed_by');
    }

    /** The approved purchase request this expense fulfils, if any. */
    public function purchaseRequest()
    {
        return $this->belongsTo(PurchaseRequest::class)->withTrashed();
    }

    public function documents(): MorphMany
    {
        return $this->morphMany(Document::class, 'documentable');
    }

    public function receipts(): MorphMany
    {
        return $this->documents()->where('document_type', Document::TYPE_RECEIPT);
    }

    public function documentRules(): array
    {
        return [
            'folder' => 'expenses',
            // A verified expense without a receipt (a missing receipt) may
            // still get its receipt; nothing else changes on it.
            'types' => $this->awaitsLateReceipt() ? [Document::TYPE_RECEIPT] : Document::TYPES,
            'uploader_roles' => ['research-assistant'],
            // The Project Leader or Finance/Admin who recorded an older
            // expense may still attach its receipt.
            'recorder_roles' => ['project-leader', 'finance-admin'],
            'recorder_id' => $this->recorded_by,
            'uploader_message' => 'Only a Research Assistant, or the Project Leader or Finance/Admin who recorded this expense, can attach documents.',
            // Expenses are no longer recorded by hand: an older one waiting
            // for its check, or a verified one missing its receipt, may still
            // get documents; an archived one may not.
            'open' => in_array($this->workflow_status, ['submitted', 'endorsed'], true) || $this->awaitsLateReceipt(),
            'closed_message' => 'Documents can be attached only to an older expense waiting for its check, or a verified expense still missing its receipt.',
            'locked' => $this->workflow_status === 'verified',
            'locked_message' => 'Documents of a verified expense cannot be deleted.',
        ];
    }

    /** Verified, but no receipt on file yet (counted under "Missing receipts"). */
    public function awaitsLateReceipt(): bool
    {
        return $this->workflow_status === 'verified' && ! $this->receipts()->exists();
    }
}

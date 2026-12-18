<?php

namespace App\Services;

use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\Expense;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Support\ManilaClock;
use App\Support\PurchaseRequestItems;
use App\Models\User;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;

/**
 * Read-only views for the Research Assistant pages (Overview, My
 * submissions, Documents). Every change goes through the existing workflow
 * endpoints (expenses, purchase requests, payroll batches, documents).
 * Figures come from ProjectFinancialService (receipt compliance) and the
 * workflow services' labels; nothing is computed here.
 *
 * "Mine" = expenses the user recorded, purchase requests the user made and
 * payroll batches the user prepared or submitted.
 *
 * Tabs (one project, the user's own records):
 *   drafts    draft
 *   waiting   submitted (the same records the Project Leader sees as "To review")
 *   returned  returned (by the Project Leader or rejected by Finance/Admin)
 *   approved  approved by the Project Leader, not finished yet
 *   completed finished: verified expenses and payroll batches, fulfilled or
 *             cancelled purchase requests (each keeps its own status pill)
 * The Overview KPIs and the sidebar badge use these same queries.
 */
class ResearchAssistantService
{
    public const TYPES = ['expense', 'payroll', 'purchase_request'];
    public const TABS = ['drafts', 'waiting', 'returned', 'approved', 'completed'];

    private const TYPE_LABELS = [
        'expense' => 'Expense',
        'payroll' => 'Payroll',
        'purchase_request' => 'Purchase request',
    ];

    // Purchase requests and payroll: "waiting" = in routing; "completed" =
    // paid by check (or older verified / fulfilled) or cancelled. Expenses are
    // no longer recorded by hand: an older one submitted or approved waits
    // for its check ("waiting"); an older draft or returned one is archived
    // ("completed", not counted). Returned and approved hold only older
    // records (converted to draft / routing).
    private const STAGES = [
        'drafts' => ['expense' => [], 'payroll' => ['draft'], 'purchase_request' => ['draft']],
        'waiting' => ['expense' => ['submitted', 'endorsed'], 'payroll' => ['submitted', 'routing'], 'purchase_request' => ['submitted', 'routing']],
        'returned' => ['expense' => ['returned'], 'payroll' => ['returned'], 'purchase_request' => ['returned']],
        'approved' => ['expense' => [], 'payroll' => ['endorsed'], 'purchase_request' => ['endorsed']],
        'completed' => ['expense' => ['verified', 'archived'], 'payroll' => ['verified', 'paid', 'cancelled'], 'purchase_request' => ['fulfilled', 'cancelled', 'paid']],
    ];

    private const AUDIT_MODEL = [
        'expense' => 'Expense',
        'payroll' => 'PayrollBatch',
        'purchase_request' => 'PurchaseRequest',
    ];

    public function __construct(
        private ProjectFinancialService $financials,
        private PayrollService $payroll
    ) {
    }

    /** 403 unless the user is a Research Assistant of this project. */
    public function requireAssistant(Project $project, User $user): void
    {
        abort_unless($user->hasRoleOn($project, 'research-assistant'), 403, 'Only a Research Assistant of this project can open this page.');
    }

    // ---------------------------------------------------------------- counts

    /** Size of one tab (all types, or one). */
    public function count(Project $project, User $user, string $tab, ?string $type = null): int
    {
        $types = $type ? [$type] : self::TYPES;

        return array_sum(array_map(fn ($t) => $this->query($project, $user, $t, $tab)->count(), $types));
    }

    /**
     * Sidebar badge: "Tracking" = the user's purchase requests and payroll in
     * routing, and older expenses waiting for their check (the "waiting" tab).
     */
    public function badges(Project $project, User $user): array
    {
        return ['tracking' => $this->count($project, $user, 'waiting')];
    }

    // ---------------------------------------------------------------- lists

    /** @return array{counts: array<string, int>, items: array<int, array<string, mixed>>} */
    public function submissions(Project $project, User $user, string $tab = 'waiting', ?string $type = null): array
    {
        $types = $type ? [$type] : self::TYPES;
        $counts = [];
        foreach (self::TABS as $name) {
            $counts[$name] = $this->count($project, $user, $name, $type);
        }

        $items = collect($types)
            ->flatMap(fn ($t) => $this->query($project, $user, $t, $tab)->get()->map(fn ($record) => $this->item($t, $record, $user)))
            ->sortByDesc(fn ($item) => [$item['updated_at'] ?? '', $item['key']])
            ->values()
            ->all();

        return ['counts' => $counts, 'items' => $items];
    }

    /** One record of the project, whatever its stage (side panel). */
    public function show(Project $project, User $user, string $type, int $id): array
    {
        $record = $this->model($type)::query()->where('project_id', $project->id)->findOrFail($id);

        return $this->item($type, $record, $user, true);
    }

    public function overview(Project $project, User $user): array
    {
        $project->loadMissing('fundingAgency');
        $compliance = $this->financials->compliance($project);
        $leaders = $project->usersWithRole('project-leader')->orderBy('name')->pluck('name');

        $latest = collect(self::TYPES)
            ->flatMap(fn ($t) => $this->mine($project, $user, $t)->orderByDesc('updated_at')->orderByDesc('id')->limit(8)->get()
                ->map(fn ($record) => $this->item($t, $record, $user)))
            ->sortByDesc(fn ($item) => [$item['updated_at'] ?? '', $item['key']])
            ->take(8)
            ->values()
            ->all();

        return [
            'project' => [
                'id' => $project->id,
                'code' => $project->code,
                'title' => $project->title,
                'funder' => $project->fundingAgency ? ($project->fundingAgency->acronym ?: $project->fundingAgency->name) : null,
                'project_leader' => $leaders->join(', ') ?: null,
            ],
            'kpis' => [
                'drafts' => $this->count($project, $user, 'drafts'),
                'waiting' => $this->count($project, $user, 'waiting'),
                'returned' => $this->count($project, $user, 'returned'),
                'missing_receipts' => $compliance['missing_receipt'],
            ],
            'submissions' => $latest,
        ];
    }

    /**
     * Documents of the project's expenses, payroll batches and purchase
     * requests (newest first), with the record each belongs to.
     *
     * @param  array{document_type?: string|null, record?: string|null}  $filters
     */
    public function documents(Project $project, array $filters, User $user): array
    {
        $classes = [
            'expense' => Expense::class,
            'payroll' => PayrollBatch::class,
            'purchase_request' => PurchaseRequest::class,
        ];
        $wanted = ! empty($filters['record']) ? [$filters['record'] => $classes[$filters['record']]] : $classes;
        // Payroll documents show personnel pay: only for those who may see it.
        if (! $user->canSeePersonnelPay($project)) {
            unset($wanted['payroll']);
        }
        if ($wanted === []) {
            return ['documents' => []];
        }

        $documents = Document::query()
            ->with(['uploader', 'documentable'])
            ->where(function (Builder $q) use ($wanted, $project) {
                foreach ($wanted as $class) {
                    $ids = $class::query()->where('project_id', $project->id)->pluck('id');
                    $q->orWhere(fn (Builder $one) => $one->where('documentable_type', (new $class())->getMorphClass())->whereIn('documentable_id', $ids));
                }
            })
            ->when($filters['document_type'] ?? null, fn ($q, $type) => $q->where('document_type', $type))
            ->orderByDesc('uploaded_at')->orderByDesc('id')
            ->limit(200)
            ->get();

        $typeOf = array_flip(array_map(fn ($class) => (new $class())->getMorphClass(), $classes));

        return [
            'documents' => $documents->map(function (Document $document) use ($typeOf) {
                $type = $typeOf[$document->documentable_type] ?? null;
                $record = $document->documentable;

                return \App\Http\Controllers\DocumentController::row($document) + [
                    'record' => $type && $record ? [
                        'type' => $type,
                        'id' => $record->id,
                        'type_label' => self::TYPE_LABELS[$type],
                        'reference' => $this->reference($type, $record),
                        'title' => $this->title($type, $record),
                    ] : null,
                ];
            })->values()->all(),
        ];
    }

    // ---------------------------------------------------------------- queries

    private function model(string $type): string
    {
        return [
            'expense' => Expense::class,
            'payroll' => PayrollBatch::class,
            'purchase_request' => PurchaseRequest::class,
        ][$type];
    }

    private function mine(Project $project, User $user, string $type): Builder
    {
        $query = $this->model($type)::query()->where('project_id', $project->id);

        return match ($type) {
            'expense' => $query->where('recorded_by', $user->id),
            'purchase_request' => $query->where('requested_by', $user->id),
            'payroll' => $query->where(fn ($q) => $q->where('prepared_by', $user->id)->orWhere('submitted_by', $user->id)),
        };
    }

    private function query(Project $project, User $user, string $type, string $tab): Builder
    {
        $query = $this->mine($project, $user, $type);

        // 'all': every stage (the Expenses and Purchase requests pages).
        return $tab === 'all' ? $query : $query->whereIn('workflow_status', self::STAGES[$tab][$type]);
    }

    // ---------------------------------------------------------------- rows

    private function item(string $type, $record, User $user, bool $full = false): array
    {
        $person = fn ($u) => $u ? ['id' => $u->id, 'name' => $u->name] : null;
        $status = $record->workflow_status;
        $returnedBy = $status === 'returned' ? $this->returnedBy($type, $record) : null;
        $documents = $record->documents()->get(['id', 'document_type', 'uploaded_by']);

        $base = [
            'key' => $type . '-' . $record->id,
            'type' => $type,
            'type_label' => self::TYPE_LABELS[$type],
            'id' => $record->id,
            'project_id' => $record->project_id,
            'reference' => $this->reference($type, $record),
            'title' => $this->title($type, $record),
            'workflow_status' => $status,
            'tab' => collect(self::STAGES)->search(fn ($stages) => in_array($status, $stages[$type], true)) ?: null,
            // Returned, or (purchase request / payroll) sent back to draft by an office.
            'return_reason' => $status === 'returned' || ($type !== 'expense' && $status === 'draft') ? $record->return_reason : null,
            'returned_by' => $person($returnedBy),
            'submitted_at' => $record->submitted_at?->toIso8601String(),
            'updated_at' => $record->updated_at?->toIso8601String(),
            'documents_count' => $documents->count(),
        ];

        $item = $base + match ($type) {
            'expense' => $this->expenseItem($record, $user, $documents),
            'payroll' => $this->payrollItem($record, $user, $documents),
            'purchase_request' => $this->purchaseRequestItem($record, $user, $documents),
        };

        if (! $full) {
            unset($item['fields'], $item['edit']);
        }

        return $item;
    }

    private function expenseItem(Expense $expense, User $user, Collection $documents): array
    {
        $expense->loadMissing(['libCategory', 'recordedBy', 'verifiedBy', 'plReviewedBy', 'purchaseRequest', 'project']);
        $receipts = $documents->where('document_type', Document::TYPE_RECEIPT)->count();
        $awaitingCheck = in_array($expense->workflow_status, ExpenseWorkflowService::AWAITING_CHECK, true);
        // The purchase request items this expense pays.
        $paidItems = PurchaseRequestItem::query()->where('expense_id', $expense->id)->orderBy('sort_order')->orderBy('id')->get();
        $itemsText = $paidItems->map(fn ($item) => $item->quantity . ' ' . $item->unit . ' ' . $item->description . ' (₱' . number_format((float) $item->estimated_cost, 2) . ')')->implode('; ');

        return [
            'details' => trim(implode(' · ', array_filter([$expense->libCategory?->line_item_name, $expense->payee]))),
            'line_item' => $expense->libCategory?->line_item_name,
            'amount' => round((float) $expense->amount, 2),
            'workflow_label' => ExpenseWorkflowService::label($expense),
            'next_step' => match ($expense->workflow_status) {
                'submitted', 'endorsed' => 'Recorded before document routing. Enter the check number and date issued when the Cashier issues it.',
                'draft', 'returned' => 'Not counted.',
                'archived' => 'Archived: expenses are no longer recorded by hand. Not counted in the budget.',
                'verified' => $receipts > 0 ? 'Counted in the budget' : 'Counted in the budget · receipt missing',
                default => null,
            },
            'receipts_count' => $receipts,
            'submitted_by' => ['id' => $expense->recordedBy?->id, 'name' => $expense->recordedBy?->name],
            'fields' => [
                ['label' => 'Line item', 'value' => $expense->libCategory?->line_item_name],
                ['label' => 'Expense date', 'value' => $expense->expense_date?->toDateString(), 'kind' => 'date'],
                ['label' => 'Payee', 'value' => $expense->payee],
                ['label' => 'Reference no.', 'value' => $expense->reference_no],
                ['label' => 'Check no.', 'value' => $expense->check_no],
                ['label' => 'Date issued', 'value' => $expense->date_issued?->toDateString(), 'kind' => 'date'],
                ['label' => 'Receipts', 'value' => (string) $receipts],
                ['label' => 'Purchase request', 'value' => $expense->purchaseRequest ? $expense->purchaseRequest->reference() . ' · ' . $expense->purchaseRequest->description : null],
                ['label' => 'Pays items', 'value' => $itemsText ?: null],
                ['label' => 'Project Leader', 'value' => $expense->plReviewedBy?->name],
                ['label' => 'Verified by', 'value' => $expense->workflow_status === 'verified' ? $expense->verifiedBy?->name : null],
            ],
            // Expenses are no longer recorded, edited or submitted by hand.
            'can_edit' => false,
            'can_delete' => false,
            'can_submit' => false,
            'can_cancel' => false,
            // An older expense submitted or approved before routing: the check makes it spent.
            'can_enter_check' => $awaitingCheck && $expense->project && $user->hasRoleOn($expense->project, 'research-assistant'),
            'can_attach_receipt' => $expense->awaitsLateReceipt(),
            'edit' => null,
        ];
    }

    private function payrollItem(PayrollBatch $batch, User $user, Collection $documents): array
    {
        $batch->loadMissing(['rows', 'verifiedBy', 'plReviewedBy']);
        $rows = $batch->rows;
        $people = $rows->count() . ' ' . ($rows->count() === 1 ? 'person' : 'people');
        $mine = in_array((int) $user->id, [(int) $batch->prepared_by, (int) $batch->submitted_by], true);
        $routing = $this->routing($batch, $user, $mine);

        return [
            'details' => $people . ' · gross ₱' . number_format((float) $rows->sum('gross_pay'), 2),
            'line_item' => null,
            'month' => $batch->monthKey(),
            'amount' => round((float) $rows->sum('gross_pay'), 2),
            'workflow_label' => PayrollService::LABELS[$batch->workflow_status] ?? $batch->workflow_status,
            'next_step' => match ($batch->workflow_status) {
                'draft' => $rows->isEmpty() ? 'Prepare the rows, then record the first office (OVCRED)' : 'Record the first office when you hand it to OVCRED',
                'routing' => $this->routingNextStep($routing['routing']),
                'paid' => 'Paid by check no. ' . $batch->check_no . ' (counted in spent)',
                'cancelled' => 'Cancelled' . ($batch->cancel_reason ? ': “' . $batch->cancel_reason . '”' : ''),
                'returned' => 'Correct it, then route it',
                'verified' => 'Verified (counted in spent)',
                default => null,
            },
            'submitted_by' => ['id' => $batch->submitted_by ?? $batch->prepared_by, 'name' => optional(User::find($batch->submitted_by ?? $batch->prepared_by))->name],
            'fields' => [
                ['label' => 'Pay period', 'value' => $batch->monthLabel()],
                ['label' => 'People', 'value' => (string) $rows->count()],
                ['label' => 'Gross pay', 'value' => round((float) $rows->sum('gross_pay'), 2), 'kind' => 'money'],
                ['label' => 'Check no.', 'value' => $batch->check_no],
                ['label' => 'Date issued', 'value' => $batch->date_issued?->toDateString(), 'kind' => 'date'],
                ['label' => 'Cancel reason', 'value' => $batch->cancel_reason],
            ],
            'can_edit' => $mine && $batch->isEditable(),
            'can_delete' => false,
            'can_submit' => false,
            'can_attach_receipt' => false,
            'edit' => null,
        ] + $routing;
    }

    private function purchaseRequestItem(PurchaseRequest $request, User $user, Collection $documents): array
    {
        $request->loadMissing(['libCategory', 'requestedBy', 'plReviewedBy', 'expenses', 'items.libCategory']);
        $mine = (int) $request->requested_by === (int) $user->id;
        $editable = in_array($request->workflow_status, ['draft', 'returned'], true);
        $supporting = $documents->whereIn('document_type', ['quotation', 'invoice'])->count();
        $items = PurchaseRequestItems::rows($request);
        $count = count($items);
        $lineSummary = PurchaseRequestItems::lineSummary($request);
        $linked = $request->expenses->map(fn ($expense) => ($expense->reference_no ?: 'EXP-' . $expense->id) . ' · ' . $expense->description)->implode('; ');
        $routing = $this->routing($request, $user, $mine);

        return [
            'details' => trim(implode(' · ', array_filter([$lineSummary, $count . ' ' . ($count === 1 ? 'item' : 'items')]))),
            'line_item' => $lineSummary,
            'pr_items' => $items,
            'pr_total' => round((float) $request->estimated_amount, 2),
            'amount' => round((float) $request->estimated_amount, 2),
            'workflow_label' => PurchaseRequestService::label($request),
            'fulfilment' => $request->fulfilment(),
            'next_step' => match ($request->workflow_status) {
                'draft' => $supporting > 0 ? 'Record the first office when you hand it to the Office of the President' : 'Attach a quotation, then route it',
                'routing' => $this->routingNextStep($routing['routing']),
                'paid' => 'Paid by check no. ' . $request->check_no . ' (counted in spent)',
                'endorsed' => 'Approved (before routing). Record the expense and tick the items it pays',
                'returned' => 'Correct it, then route it',
                'fulfilled' => collect($items)->every(fn ($item) => $item['status'] === 'paid')
                    ? 'Fulfilled: every item is paid'
                    : 'Every item has an expense; waiting for Finance/Admin to verify them',
                'cancelled' => ($request->fulfilment() === 'none' ? 'Cancelled' : 'Cancelled; items already linked stay with their expenses')
                    . ($request->cancel_reason ? ': “' . $request->cancel_reason . '”' : ''),
                default => null,
            },
            'submitted_by' => ['id' => $request->requestedBy?->id, 'name' => $request->requestedBy?->name],
            'fields' => array_merge([
                ['label' => 'Purpose / remarks', 'value' => $request->description],
                ['label' => 'Total', 'value' => round((float) $request->estimated_amount, 2), 'kind' => 'money'],
                ['label' => 'Supplier / payee', 'value' => $request->supplier],
            ], PurchaseRequestItems::numberFields($request), [
                ['label' => 'Check no.', 'value' => $request->check_no],
                ['label' => 'Date issued', 'value' => $request->date_issued?->toDateString(), 'kind' => 'date'],
                ['label' => $request->expenses->count() > 1 ? 'Expenses' : 'Expense', 'value' => $linked ?: null],
                ['label' => 'Cancel reason', 'value' => $request->cancel_reason],
            ]),
            'can_edit' => $mine && $editable,
            'can_delete' => $mine && $request->workflow_status === 'draft',
            'can_submit' => false,
            'can_upload' => $mine && $editable,
            'can_set_numbers' => $mine && ! in_array($request->workflow_status, ['cancelled'], true),
            'numbers' => collect(PurchaseRequest::NUMBER_FIELDS)
                ->mapWithKeys(fn ($field) => [$field => $request->{$field} instanceof \DateTimeInterface ? $request->{$field}->format('Y-m-d') : $request->{$field}])
                ->all(),
            'can_attach_receipt' => false,
            'edit' => $mine ? [
                'funding_source' => $request->funding_source ?: 'funder',
                'purpose' => $request->description,
                'supplier' => $request->supplier,
                'items' => array_map(fn ($item) => array_intersect_key($item, array_flip(['lib_category_id', 'quantity', 'unit', 'description', 'unit_cost'])), $items),
            ] : null,
        ] + $routing;
    }

    /**
     * The routing of a purchase request or payroll batch (summary from
     * DisbursementRoutingService) and what this Research Assistant may do:
     *   can_route         record the next office (draft or in routing, not at the Cashier yet)
     *   can_issue_check   enter the check (at the Cashier)
     *   can_back_to_draft an office sent it back (in routing, remarks)
     *   can_undo_step     take back the last office recorded (not the first)
     *   can_cancel        the maker only, draft or in routing, reason
     * The server checks every rule again; these only decide the buttons.
     */
    private function routing($record, User $user, bool $mine): array
    {
        $summary = app(DisbursementRoutingService::class)->summary($record);
        $status = $record->workflow_status;
        $assistant = $record->project && $user->hasRoleOn($record->project, 'research-assistant');
        $atCashier = $record->current_office === \App\Models\RoutingStep::CASHIER;
        // Starting the routing is new spending: not once the project is closing.
        $open = $status === 'routing' || ($record->project && ! in_array($record->project->lifecycleStatus(), \App\Models\Project::NO_SPENDING_STATUSES, true));

        return [
            'routing' => $summary,
            'can_route' => $assistant && $open && in_array($status, ['draft', 'routing'], true) && $summary['next_office'] !== null && ! $atCashier,
            'can_issue_check' => $assistant && $status === 'routing' && $atCashier,
            'can_back_to_draft' => $assistant && $status === 'routing',
            'can_undo_step' => $assistant && $status === 'routing' && count($summary['steps']) > 1,
            'can_cancel' => $mine && $assistant && in_array($status, ['draft', 'routing'], true),
        ];
    }

    /** "At the Budget Office since Nov 3, 2026. Record when Accounting receives it." */
    private function routingNextStep(array $summary): string
    {
        $last = end($summary['steps']) ?: null;
        // received_at is a calendar day (Y-m-d): read it as that day in Manila, never shifted from UTC.
        $since = $last && $last['received_at']
            ? ' since ' . Carbon::parse($last['received_at'], ManilaClock::TIMEZONE)->format('M j, Y')
            : '';
        $at = $summary['current_office_label']
            ? 'At ' . $summary['current_office_label'] . $since . '.'
            : 'In routing.';
        if ($summary['current_office'] === \App\Models\RoutingStep::CASHIER) {
            return $at . ' Enter the check number and date issued when the Cashier issues it.';
        }

        return $at . ($summary['next_office_label'] ? ' Record when ' . $summary['next_office_label'] . ' receives it.' : '');
    }

    private function reference(string $type, $record): string
    {
        return match ($type) {
            'expense' => $record->reference_no ?: 'EXP-' . $record->id,
            'payroll' => $record->reference(),
            'purchase_request' => $record->reference(),
        };
    }

    private function title(string $type, $record): string
    {
        return match ($type) {
            'payroll' => 'Payroll ' . $record->monthLabel(),
            default => (string) $record->description,
        };
    }

    /**
     * Who sent a returned record back: the latest "returned" / "rejected"
     * audit entry on it, else the reviewer columns (latest decision).
     */
    private function returnedBy(string $type, $record): ?User
    {
        $entry = AuditTrail::query()
            ->where('model_type', self::AUDIT_MODEL[$type])->where('model_id', $record->id)
            ->whereIn('action', ['returned', 'rejected'])
            ->orderByDesc('created_at')->orderByDesc('id')
            ->first();
        if ($entry && $entry->user_id) {
            return User::find($entry->user_id);
        }

        $leaderAt = $record->pl_reviewed_at ?? null;
        $financeAt = $record->verified_at ?? null;
        $financeId = $record->verified_by ?? null;
        if ($financeId && (! $leaderAt || ($financeAt && $financeAt->greaterThan($leaderAt)))) {
            return User::find($financeId);
        }

        return $record->pl_reviewed_by ? User::find($record->pl_reviewed_by) : null;
    }
}

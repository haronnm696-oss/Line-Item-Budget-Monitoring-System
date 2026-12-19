<?php

namespace App\Services;

use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\PayrollBatch;
use App\Models\Project;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Models\RoutingStep;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use App\Support\ManilaClock;
use App\Support\RecordLinks;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * Document routing and the Cashier's check, for purchase requests (MOOE) and
 * payroll batches (PS). The offices have no accounts: the Research Assistant
 * records each step, with the date the office received the document.
 *
 *   purchase request  OP -> OVCRED -> Budget -> Accounting -> Cashier
 *   payroll batch           OVCRED -> Budget -> Accounting -> Cashier
 *
 *   draft --first office--> routing --next office ...--> routing (Cashier)
 *         <--back to draft (remarks)--                   --check--> paid
 *   draft / routing --cancel (maker, reason)--> cancelled
 *
 * Offices follow in order, none skipped. Back to draft keeps the steps as
 * history; the next routing starts a new round from the first office.
 *
 * Money: while in routing nothing is spent and nothing is shown as
 * committed, but a new request or batch may not use money in routing
 * (ProjectFinancialService::routingAmounts / available_for_new). Starting
 * the routing checks the line items and the released total. The check at
 * the Cashier creates verified expenses, one per line item (and funding
 * source), with the check number and date; it is refused when a line item
 * no longer has the money (allocated - spent) or the funder money would pass
 * the released total.
 *
 * Who acts: OFFICE_ACTORS (per office) and ISSUERS (the check). To give
 * Finance/Admin a step later, add its role there, or add a stage before
 * "paid"; nothing else here decides roles. Within that role, only the
 * Research Assistant who made the record records, corrects or takes back its
 * steps, sends it back to draft or cancels it (requireMaker); any Research
 * Assistant of the project may enter the check.
 *
 * One audit entry per action (AuditLogger); the Project Leader and
 * Finance/Admin are notified when routing starts and when the check is
 * issued, and the Project Leader when the Cashier receives it (routing done).
 */
class DisbursementRoutingService
{
    use RunsWorkflow;

    public const KIND_PURCHASE_REQUEST = 'purchase_request';
    public const KIND_PAYROLL = 'payroll';

    public const ROUTES = [
        self::KIND_PURCHASE_REQUEST => [RoutingStep::OP, RoutingStep::OVCRED, RoutingStep::BUDGET, RoutingStep::ACCOUNTING, RoutingStep::CASHIER],
        self::KIND_PAYROLL => [RoutingStep::OVCRED, RoutingStep::BUDGET, RoutingStep::ACCOUNTING, RoutingStep::CASHIER],
    ];

    /** Roles that record each office's step. */
    public const OFFICE_ACTORS = [
        RoutingStep::OP => ['research-assistant'],
        RoutingStep::OVCRED => ['research-assistant'],
        RoutingStep::BUDGET => ['research-assistant'],
        RoutingStep::ACCOUNTING => ['research-assistant'],
        RoutingStep::CASHIER => ['research-assistant'],
    ];

    /** Roles that enter the check number and date issued. */
    public const ISSUERS = ['research-assistant'];

    public const LABELS = [
        'draft' => 'Draft',
        'routing' => 'In routing',
        'paid' => 'Paid (check issued)',
        'cancelled' => 'Cancelled',
        // Older stages (before routing).
        'submitted' => 'Submitted',
        'endorsed' => 'Approved by Project Leader',
        'returned' => 'Returned',
        'fulfilled' => 'Fulfilled',
        'verified' => 'Recorded',
    ];

    public function __construct(private ProjectFinancialService $financials)
    {
    }

    // ---------------------------------------------------------------- steps

    /**
     * Record that the next office received the document on $receivedAt. The
     * first office of a draft starts the routing (with the money checks).
     */
    public function recordStep(Model $record, string $office, string $receivedAt, ?string $remarks, User $actor): Model
    {
        $kind = $this->kind($record);
        $project = $record->project;
        $this->requireRole($project, $actor, self::OFFICE_ACTORS[$office] ?? ['research-assistant'], 'Only a Research Assistant of this project can record where a document is.');
        $this->requireMaker($record, $actor, 'Only the Research Assistant who prepared it can record its routing.');
        $this->requireState($record, ['draft', 'routing'], 'routed');
        $starting = $record->workflow_status === 'draft';

        if ($starting) {
            app(ProjectLifecycleService::class)->requireOpenForSpending($project);
            $this->requireReadyToRoute($record);
        }

        $record = AuditLogger::transaction(function () use ($record, $kind, $office, $receivedAt, $remarks, $actor) {
            // Project first, then the record (the same order as issueCheck()).
            $this->lockProject((int) $record->project_id);
            $locked = $this->lockRecord($record);
            $this->requireState($locked, ['draft', 'routing'], 'routed');
            $starting = $locked->workflow_status === 'draft';
            $round = $starting ? (int) $locked->routing_round + 1 : (int) $locked->routing_round;
            $steps = $starting ? collect() : $this->stepsOf($locked, $round);

            $this->requireNextOffice($kind, $steps, $office);
            $this->requireDateAfter($steps->last(), $receivedAt, 'received_at');

            if ($starting) {
                // Under the project lock: the release cap and the line items.
                $this->requireWithinBalance($locked);
            }

            $old = $locked->only(['workflow_status', 'current_office', 'routing_round']);
            $changes = ['current_office' => $office];
            if ($starting) {
                $changes += ['workflow_status' => 'routing', 'routing_round' => $round, 'routed_at' => now(), 'return_reason' => null];
            }
            $locked->update($changes);
            $this->syncRows($locked);

            RoutingStep::create([
                'project_id' => $locked->project_id,
                'routable_type' => $locked->getMorphClass(),
                'routable_id' => $locked->id,
                'round' => $round,
                'office' => $office,
                'sequence' => $steps->count() + 1,
                'received_at' => $receivedAt,
                'recorded_by' => $actor->id,
                'remarks' => $this->clean($remarks),
            ]);

            AuditLogger::write('routed', $locked, $old, $locked->fresh()->only(array_keys($old)) + ['received_at' => $receivedAt], $actor,
                RoutingStep::officeLabel($office) . ' received it on ' . $receivedAt . '.' . ($this->clean($remarks) ? ' ' . $this->clean($remarks) : ''));

            return $locked->fresh();
        });

        if ($starting) {
            $this->notifyWatchers($record, 'routing_started', $actor);
        }
        // The last office: the routing is done and the check can be entered.
        if ($office === RoutingStep::CASHIER) {
            $this->notifyRoutingDone($record, $actor);
        }

        return $record;
    }

    /** Correct the date (and remarks) of the last step of the current routing. */
    public function correctStep(RoutingStep $step, string $receivedAt, ?string $remarks, User $actor): RoutingStep
    {
        $record = $this->recordOf($step);
        $this->requireRole($record->project, $actor, self::OFFICE_ACTORS[$step->office] ?? ['research-assistant'], 'Only a Research Assistant of this project can correct a routing step.');
        $this->requireMaker($record, $actor, 'Only the Research Assistant who prepared it can correct its routing.');

        return AuditLogger::transaction(function () use ($step, $record, $receivedAt, $remarks, $actor) {
            $locked = $this->lockRecord($record);
            $steps = $this->requireLastStep($locked, $step);
            $this->requireDateAfter($steps->slice(0, -1)->last(), $receivedAt, 'received_at');

            $old = ['office' => $step->office, 'received_at' => $step->received_at?->toDateString(), 'remarks' => $step->remarks];
            $step->update(['received_at' => $receivedAt, 'remarks' => $remarks === null ? $step->remarks : $this->clean($remarks)]);
            $fresh = $step->fresh();
            AuditLogger::write('step_corrected', $locked, $old, ['office' => $fresh->office, 'received_at' => $fresh->received_at?->toDateString(), 'remarks' => $fresh->remarks], $actor);

            return $fresh;
        });
    }

    /**
     * Take back the last step of the current routing (recorded by mistake).
     * The first step cannot be taken back: send it back to draft instead.
     */
    public function undoStep(RoutingStep $step, User $actor): Model
    {
        $record = $this->recordOf($step);
        $this->requireRole($record->project, $actor, self::OFFICE_ACTORS[$step->office] ?? ['research-assistant'], 'Only a Research Assistant of this project can take back a routing step.');
        $this->requireMaker($record, $actor, 'Only the Research Assistant who prepared it can take back a routing step.');

        return AuditLogger::transaction(function () use ($step, $record, $actor) {
            $locked = $this->lockRecord($record);
            $steps = $this->requireLastStep($locked, $step);
            if ($steps->count() < 2) {
                throw ValidationException::withMessages(['step' => ['The first office cannot be taken back. Send it back to draft instead.']]);
            }

            $previous = $steps->slice(-2, 1)->first();
            $old = ['current_office' => $locked->current_office, 'office' => $step->office, 'received_at' => $step->received_at?->toDateString()];
            $step->delete();
            $locked->update(['current_office' => $previous->office]);
            AuditLogger::write('step_undone', $locked, $old, ['current_office' => $previous->office], $actor, RoutingStep::officeLabel($old['office']) . ' step taken back.');

            return $locked->fresh();
        });
    }

    /**
     * An office sent it back: return it to draft for correction (remarks
     * required). The steps stay as history; routing starts again later.
     */
    public function returnToDraft(Model $record, string $remarks, User $actor): Model
    {
        $this->requireRole($record->project, $actor, ['research-assistant'], 'Only a Research Assistant of this project can send a document back to draft.');
        $this->requireMaker($record, $actor, 'Only the Research Assistant who prepared it can send it back to draft.');
        $this->requireState($record, ['routing'], 'sent back to draft');
        $remarks = $this->requireReason($remarks, 'Say why it was sent back (remarks are required).');

        return AuditLogger::transaction(function () use ($record, $remarks, $actor) {
            $locked = $this->lockRecord($record);
            $this->requireState($locked, ['routing'], 'sent back to draft');
            $old = $locked->only(['workflow_status', 'current_office', 'return_reason']);
            $locked->update(['workflow_status' => 'draft', 'current_office' => null, 'return_reason' => $remarks]);
            $this->syncRows($locked);
            AuditLogger::write('returned_to_draft', $locked, $old, $locked->fresh()->only(array_keys($old)), $actor, $remarks);

            return $locked->fresh();
        });
    }

    /** Cancel a draft or a record in routing: only the Research Assistant who made it, with a reason. */
    public function cancel(Model $record, string $reason, User $actor): Model
    {
        $this->requireRole($record->project, $actor, ['research-assistant'], 'Only the Research Assistant who made it can cancel it.');
        $this->requireMaker($record, $actor, 'Only the Research Assistant who made it can cancel it.');
        $this->requireState($record, ['draft', 'routing'], 'cancelled');
        $reason = $this->requireReason($reason, 'A reason is required to cancel.');

        return AuditLogger::transaction(function () use ($record, $reason, $actor) {
            $locked = $this->lockRecord($record);
            $this->requireState($locked, ['draft', 'routing'], 'cancelled');
            $old = $locked->only(['workflow_status', 'current_office']);
            $locked->update(['workflow_status' => 'cancelled', 'cancelled_at' => now(), 'cancelled_by' => $actor->id, 'cancel_reason' => $reason]);
            $this->syncRows($locked);
            AuditLogger::write('cancelled', $locked, $old, $locked->fresh()->only(array_keys($old)), $actor, $reason);

            return $locked->fresh();
        });
    }

    // ---------------------------------------------------------------- check

    /**
     * The Cashier issued the check: record its number and date, and create
     * the verified expenses (one per line item and source, one check number
     * for all). Only at the Cashier step.
     *
     * @return array{record: Model, expenses: Collection<int, Expense>}
     */
    public function issueCheck(Model $record, string $checkNo, string $dateIssued, User $actor): array
    {
        $kind = $this->kind($record);
        $project = $record->project;
        $this->requireRole($project, $actor, self::ISSUERS, 'Only a Research Assistant of this project can enter the check.');
        // Like the routing steps: only the one who made it enters its check.
        $this->requireMaker($record, $actor, 'Only the Research Assistant who prepared it can enter its check.');
        $this->requireState($record, ['routing'], 'paid');
        $checkNo = trim($checkNo);
        if ($checkNo === '') {
            throw ValidationException::withMessages(['check_no' => ['Enter the check number.']]);
        }
        app(ProjectLifecycleService::class)->requireBeforeTermination($project, $dateIssued, 'date_issued');
        if ($record instanceof PayrollBatch) {
            // Every month of the batch must be up to the termination month.
            app(ProjectLifecycleService::class)->requireBeforeTermination($project, $record->periodEnd(), 'period');
        }

        $result = AuditLogger::transaction(function () use ($record, $kind, $project, $checkNo, $dateIssued, $actor) {
            // The project lock first, so two checks cannot both pass the limits.
            $released = $this->financials->requireReleased($project, 'date_issued');
            $locked = $this->lockRecord($record);
            $this->requireState($locked, ['routing'], 'paid');
            if ($locked->current_office !== RoutingStep::CASHIER) {
                throw ValidationException::withMessages(['check_no' => ['The check is entered once the Cashier has it. It is now at ' . (RoutingStep::officeLabel($locked->current_office) ?? 'no office yet') . '.']]);
            }
            $this->requireDateAfter($this->stepsOf($locked, (int) $locked->routing_round)->last(), $dateIssued, 'date_issued', 'The date issued cannot be before the Cashier received it (%s).');
            $this->requireUniqueCheck($locked, $checkNo);

            $amounts = $this->amounts($locked, true);
            if ($amounts === []) {
                throw ValidationException::withMessages(['check_no' => ['There is nothing left to pay.']]);
            }
            $this->requireCashierLimits($project, $amounts, $released);

            $expenses = collect();
            foreach ($amounts as $row) {
                $expense = Expense::create($this->expenseFields($locked, $kind, $row, $checkNo, $dateIssued, $actor));
                if ($kind === self::KIND_PURCHASE_REQUEST) {
                    PurchaseRequestItem::query()->whereKey($row['item_ids'])->update(['expense_id' => $expense->id]);
                }
                AuditLogger::write('created', $expense, [], $expense->only(['project_id', 'lib_category_id', 'funding_source', 'source', 'purchase_request_id', 'payroll_batch_id', 'check_no', 'date_issued', 'payee', 'description', 'amount', 'workflow_status']), $actor, 'Created by the check ' . $checkNo . '.');
                $expenses->push($expense->fresh());
            }

            $old = $locked->only(['workflow_status', 'check_no', 'date_issued']);
            $locked->update(['workflow_status' => 'paid', 'check_no' => $checkNo, 'date_issued' => $dateIssued, 'issued_by' => $actor->id, 'issued_at' => now()]);
            $this->syncRows($locked);
            $fresh = $locked->fresh();
            AuditLogger::write('check_issued', $fresh, $old + ['date_issued' => null], [
                'workflow_status' => $fresh->workflow_status,
                'check_no' => $fresh->check_no,
                'date_issued' => $fresh->date_issued?->toDateString(),
                'amount' => round((float) $expenses->sum('amount'), 2),
            ], $actor);

            return ['record' => $fresh, 'expenses' => $expenses];
        });

        $this->notifyWatchers($result['record'], 'check_issued', $actor);

        return $result;
    }

    // ---------------------------------------------------------------- reading

    /** The kind of a routable record. */
    public function kind(Model $record): string
    {
        return match (true) {
            $record instanceof PurchaseRequest => self::KIND_PURCHASE_REQUEST,
            $record instanceof PayrollBatch => self::KIND_PAYROLL,
            default => throw new \InvalidArgumentException('Not a routable record.'),
        };
    }

    public static function label(?string $status): string
    {
        return self::LABELS[$status] ?? (string) $status;
    }

    /**
     * The routing of one record for the screens: stage, current office,
     * next office, the steps of the current routing and earlier ones.
     *
     * @return array<string, mixed>
     */
    public function summary(Model $record): array
    {
        $kind = $this->kind($record);
        $steps = $record->relationLoaded('routingSteps') ? $record->routingSteps : $record->routingSteps()->with('recordedBy')->get();
        $round = (int) $record->routing_round;
        // The steps of the current round: while in routing, once paid (the
        // check closes the round) and when cancelled (the last round). A draft
        // has none: its next routing starts a new round. Older rounds are history.
        $current = in_array($record->workflow_status, ['routing', 'paid', 'cancelled'], true)
            ? $steps->where('round', $round)->values()
            : collect();
        $next = match ($record->workflow_status) {
            'draft' => self::ROUTES[$kind][0],
            'routing' => self::ROUTES[$kind][$current->count()] ?? null,
            default => null,
        };
        $step = fn (RoutingStep $s) => [
            'id' => $s->id,
            'round' => (int) $s->round,
            'office' => $s->office,
            'office_label' => RoutingStep::officeLabel($s->office),
            'received_at' => $s->received_at?->toDateString(),
            'remarks' => $s->remarks,
            'recorded_by' => $s->recordedBy?->name,
            // When the step was entered in the system (received_at is the office's day).
            'recorded_at' => $s->created_at?->toIso8601String(),
        ];

        return [
            'kind' => $kind,
            'workflow_status' => $record->workflow_status,
            'status_label' => self::label($record->workflow_status),
            'route' => array_map(fn ($office) => ['office' => $office, 'office_label' => RoutingStep::officeLabel($office)], self::ROUTES[$kind]),
            'current_office' => $record->current_office,
            'current_office_label' => RoutingStep::officeLabel($record->current_office),
            // When the current office received it (the last step of this round).
            'current_received_at' => $record->workflow_status === 'routing' ? $current->last()?->received_at?->toDateString() : null,
            'next_office' => $next,
            'next_office_label' => RoutingStep::officeLabel($next),
            'round' => $round,
            'routed_at' => $record->routed_at?->toIso8601String(),
            'steps' => $current->map($step)->values()->all(),
            'history' => $steps->reject(fn (RoutingStep $s) => $current->contains('id', $s->id))->map($step)->values()->all(),
            'return_reason' => $record->return_reason,
            'check_no' => $record->check_no,
            'date_issued' => $record->date_issued?->toDateString(),
            'issued_by' => $record->issuedBy?->name,
            'issued_at' => $record->issued_at?->toIso8601String(),
            'cancel_reason' => $record->cancel_reason,
            // At the Cashier only (the check is next): what the check counts
            // as spent, per line item, for the "Enter the check" review.
            'charges' => $record->workflow_status === 'routing' && $next === null ? $this->charges($record) : [],
        ];
    }

    /**
     * What the Cashier's check will count as spent, one row per line item
     * (funder and implementing agency shares added together), in line item order.
     *
     * @return array<int, array{lib_category_id: int, line_item: string, amount: float}>
     */
    public function charges(Model $record): array
    {
        $byLine = [];
        foreach ($this->amounts($record) as $row) {
            $id = $row['lib_category_id'];
            $byLine[$id] = round(($byLine[$id] ?? 0.0) + $row['amount'], 2);
        }
        if ($byLine === []) {
            return [];
        }
        $names = LibCategory::query()->whereIn('id', array_keys($byLine))->orderBy('id')->pluck('line_item_name', 'id');

        return $names->map(fn ($name, $id) => [
            'lib_category_id' => (int) $id,
            'line_item' => (string) $name,
            'amount' => $byLine[$id],
        ])->values()->all();
    }

    /**
     * Purchase requests and payroll batches of the project in routing, each
     * with its routing summary.
     *
     * @return array<int, array<string, mixed>>
     */
    public function inRouting(Project $project): array
    {
        $requests = PurchaseRequest::query()->where('project_id', $project->id)->where('workflow_status', 'routing')
            ->with(['routingSteps.recordedBy', 'requestedBy', 'items'])->orderBy('routed_at')->get()
            ->map(fn (PurchaseRequest $r) => [
                'id' => $r->id,
                'reference' => $r->pr_no ?: $r->reference(),
                'title' => $r->description,
                'payee' => $r->supplier,
                'amount' => round((float) collect($this->amounts($r))->sum('amount'), 2),
                'prepared_by' => $r->requestedBy?->name,
                // Who may enter its check ("Add disbursement"); null: anyone (older rows).
                'maker_id' => $r->requested_by !== null ? (int) $r->requested_by : null,
            ] + $this->summary($r));

        $batches = PayrollBatch::query()->where('project_id', $project->id)->where('workflow_status', 'routing')
            ->with(['routingSteps.recordedBy', 'preparedBy'])->orderBy('routed_at')->get()
            ->map(fn (PayrollBatch $b) => [
                'id' => $b->id,
                'reference' => $b->reference(),
                'title' => 'Payroll ' . $b->monthLabel(),
                'payee' => null,
                'amount' => round((float) $b->rows()->sum('gross_pay'), 2),
                'prepared_by' => $b->preparedBy?->name,
                'maker_id' => $b->makerId() !== null ? (int) $b->makerId() : null,
            ] + $this->summary($b));

        return $requests->concat($batches)->sortBy('routed_at')->values()->all();
    }

    /**
     * What the record charges, per line item and source: a purchase
     * request's items without an expense yet (an item an older expense
     * already pays is left out), or a batch's gross pay per PS line item
     * (funder). $store: a request stored without items gets its single
     * "lot" item saved first, so the check can link it (only when paying).
     *
     * @return array<string, array{lib_category_id: int, funding_source: string, amount: float, item_ids: array<int, int>}>
     */
    public function amounts(Model $record, bool $store = false): array
    {
        $out = [];
        $add = function (int $line, string $source, float $amount, ?int $itemId = null) use (&$out) {
            $key = $line . ':' . $source;
            $out[$key] ??= ['lib_category_id' => $line, 'funding_source' => $source, 'amount' => 0.0, 'item_ids' => []];
            $out[$key]['amount'] = round($out[$key]['amount'] + $amount, 2);
            if ($itemId) {
                $out[$key]['item_ids'][] = $itemId;
            }
        };

        if ($record instanceof PurchaseRequest) {
            $items = $store ? $record->storedItems() : $record->lineItems();
            foreach ($items as $item) {
                if ($item->expense_id) {
                    continue;
                }
                $add((int) $item->lib_category_id, ProjectFinancialService::source($item->funding_source), (float) $item->estimated_cost, $item->id ? (int) $item->id : null);
            }
        } else {
            foreach ($record->rows()->get()->groupBy('lib_category_id') as $line => $rows) {
                $add((int) $line, ProjectFinancialService::PAYROLL_SOURCE, (float) $rows->sum('gross_pay'));
            }
        }

        return $out;
    }

    // ---------------------------------------------------------------- checks

    /** What a record needs before its first office (outside the lock). */
    private function requireReadyToRoute(Model $record): void
    {
        if ($record instanceof PurchaseRequest) {
            if (! $record->supportingDocuments()->exists()) {
                throw ValidationException::withMessages(['documents' => ['Attach a quotation or invoice before routing.']]);
            }
            // MOOE only: an older draft may still carry a PS item (honoraria or
            // not); it must be moved to a MOOE line item before routing.
            $lineIds = $record->lineItems()->pluck('lib_category_id')->map(fn ($id) => (int) $id)->unique()->all();
            if (LibCategory::query()->whereIn('id', $lineIds)->where('category_type', 'PS')->exists()) {
                throw ValidationException::withMessages(['items' => [PurchaseRequestService::MOOE_ONLY]]);
            }
            if ($this->amounts($record) === []) {
                throw ValidationException::withMessages(['items' => ['Add at least one item before routing.']]);
            }

            return;
        }

        if (! $record->rows()->exists()) {
            throw ValidationException::withMessages(['rows' => ['There is no payroll in this batch to route.']]);
        }
        if ($why = app(PayrollService::class)->recomputeReason($record)) {
            throw ValidationException::withMessages(['rows' => [$why]]);
        }
    }

    /**
     * Starting the routing: each line item and source must have the amount
     * in available_for_new (allocated - spent - pending - other records in
     * routing; this draft is not counted yet), and the funder part must fit
     * the released total (money in routing counted).
     */
    private function requireWithinBalance(Model $record): void
    {
        $project = $record->project;
        $amounts = $this->amounts($record);
        $funder = round((float) collect($amounts)->where('funding_source', LibCategory::SOURCE_FUNDER)->sum('amount'), 2);
        if ($funder > 0) {
            $this->financials->requireWithinReleased($project, $funder, 0.0, 'amount');
        }

        $problems = [];
        foreach ($amounts as $row) {
            $balance = $this->financials->sourceBalance($project, $row['lib_category_id'], $row['funding_source']);
            if (! $balance) {
                continue;
            }
            $free = round((float) $balance['available_for_new'], 2);
            if ($row['amount'] > $free + 0.004) {
                $problems[] = self::overMessage($balance['name'], $row['amount'], $free, (float) $balance['in_routing']);
            }
        }
        if ($problems) {
            $problems[] = 'Lower the amounts or ask the Project Leader for a realignment.';
            throw ValidationException::withMessages(['amount' => [implode(' ', $problems)]]);
        }
    }

    /** "₱X on Supplies is more than the ₱Y still available (₱Z is in routing)." */
    public static function overMessage(string $line, float $amount, float $free, float $inRouting): string
    {
        return sprintf(
            '₱%s on %s is more than the ₱%s still available%s.',
            number_format($amount, 2),
            $line,
            number_format(max(0, $free), 2),
            $inRouting > 0 ? ' (₱' . number_format($inRouting, 2) . ' is in routing)' : ''
        );
    }

    /**
     * At the Cashier: each line item and source must still have the amount
     * (allocated - spent; other records in routing do not block the one
     * being paid), and the funder money spent plus this check may not pass
     * the released total.
     */
    private function requireCashierLimits(Project $project, array $amounts, float $released): void
    {
        $balancing = collect($this->financials->balancing($project)['line_items'])->keyBy('id');
        $problems = [];
        foreach ($amounts as $row) {
            $line = $balancing->get($row['lib_category_id']);
            if (! $line) {
                continue;
            }
            $source = $line['sources'][$row['funding_source']];
            $left = round($source['allocated'] - $source['spent'], 2);
            if ($row['amount'] > $left + 0.004) {
                $problems[] = sprintf('₱%s on %s is more than the ₱%s left on it.', number_format($row['amount'], 2), $line['name'], number_format(max(0, $left), 2));
            }
        }
        if ($problems) {
            $problems[] = 'The check cannot be recorded. Ask the Project Leader for a realignment first.';
            throw ValidationException::withMessages(['amount' => [implode(' ', $problems)]]);
        }

        $funderSpent = round((float) $balancing->sum(fn ($line) => $line['sources'][LibCategory::SOURCE_FUNDER]['spent']), 2);
        $funder = round((float) collect($amounts)->where('funding_source', LibCategory::SOURCE_FUNDER)->sum('amount'), 2);
        if ($funder > 0 && round($funderSpent + $funder, 2) > $released + 0.004) {
            throw ValidationException::withMessages(['amount' => [sprintf(
                'This check would bring spending to ₱%s, more than the ₱%s released so far. Ask the Project Leader to request the next release.',
                number_format($funderSpent + $funder, 2),
                number_format($released, 2)
            )]]);
        }
    }

    private function requireNextOffice(string $kind, Collection $steps, string $office): void
    {
        $route = self::ROUTES[$kind];
        if (! in_array($office, $route, true)) {
            throw ValidationException::withMessages(['office' => ['This office is not on the route.']]);
        }
        $expected = $route[$steps->count()] ?? null;
        if ($expected === null) {
            throw ValidationException::withMessages(['office' => ['It is already at the Cashier. Enter the check.']]);
        }
        if ($office !== $expected) {
            throw ValidationException::withMessages(['office' => ['The next office is ' . RoutingStep::officeLabel($expected) . '. Offices follow in order; none is skipped.']]);
        }
    }

    /** Not before the previous step's date, and not in the future (today in Asia/Manila, not UTC). */
    private function requireDateAfter(?RoutingStep $previous, string $date, string $field, string $message = 'The date cannot be before the previous office received it (%s).'): void
    {
        $day = Carbon::parse($date)->startOfDay();
        if ($day->toDateString() > ManilaClock::todayString()) {
            throw ValidationException::withMessages([$field => ['The date cannot be in the future.']]);
        }
        if ($previous && $previous->received_at && $day->lt($previous->received_at->copy()->startOfDay())) {
            throw ValidationException::withMessages([$field => [sprintf($message, $previous->received_at->format('M j, Y'))]]);
        }
    }

    /** A check number is used by one purchase request or payroll of the project only. */
    private function requireUniqueCheck(Model $record, string $checkNo): void
    {
        $taken = PurchaseRequest::query()->where('project_id', $record->project_id)->where('check_no', $checkNo)
            ->when($record instanceof PurchaseRequest, fn ($q) => $q->whereKeyNot($record->id))->exists()
            || PayrollBatch::query()->where('project_id', $record->project_id)->where('check_no', $checkNo)
                ->when($record instanceof PayrollBatch, fn ($q) => $q->whereKeyNot($record->id))->exists();
        if ($taken) {
            throw ValidationException::withMessages(['check_no' => ['This check number is already recorded for another purchase request or payroll of this project.']]);
        }
    }

    /** The steps of the current routing; refused unless $step is its last one. */
    private function requireLastStep(Model $record, RoutingStep $step): Collection
    {
        if ($record->workflow_status !== 'routing') {
            throw ValidationException::withMessages(['step' => ['Only a step of a document in routing can be changed.']]);
        }
        $steps = $this->stepsOf($record, (int) $record->routing_round);
        if ((int) $steps->last()?->id !== (int) $step->id) {
            throw ValidationException::withMessages(['step' => ['Only the last step of the current routing can be changed.']]);
        }

        return $steps;
    }

    // ---------------------------------------------------------------- helpers

    private function lockProject(int $projectId): void
    {
        Project::query()->whereKey($projectId)->lockForUpdate()->first();
    }

    private function stepsOf(Model $record, int $round): Collection
    {
        return RoutingStep::query()
            ->where('routable_type', $record->getMorphClass())
            ->where('routable_id', $record->id)
            ->where('round', $round)
            ->orderBy('sequence')->orderBy('id')
            ->get();
    }

    private function recordOf(RoutingStep $step): Model
    {
        $record = $step->routable;
        if (! $record instanceof PurchaseRequest && ! $record instanceof PayrollBatch) {
            abort(404);
        }

        return $record;
    }

    /**
     * Every Research Assistant of the project sees a purchase request or
     * payroll, but only the one who made it routes, corrects, sends back or
     * cancels it (403). The check is not limited to the maker.
     */
    private function requireMaker(Model $record, User $actor, string $message): void
    {
        if (! $record->madeBy($actor)) {
            abort(403, $message);
        }
    }

    /** A batch's rows follow its stage (no per-row audit entries). */
    private function syncRows(Model $record): void
    {
        if (! $record instanceof PayrollBatch) {
            return;
        }
        Payroll::query()->where('payroll_batch_id', $record->id)->update([
            'workflow_status' => $record->workflow_status,
            'status' => Payroll::STATUS_FOR_WORKFLOW[$record->workflow_status] ?? 'draft',
            'return_reason' => $record->return_reason,
            'updated_at' => now(),
        ]);
    }

    private function expenseFields(Model $record, string $kind, array $row, string $checkNo, string $dateIssued, User $actor): array
    {
        $common = [
            'project_id' => $record->project_id,
            'lib_category_id' => $row['lib_category_id'],
            'funding_source' => $row['funding_source'],
            'amount' => $row['amount'],
            'expense_date' => $dateIssued,
            'date_issued' => $dateIssued,
            'check_no' => $checkNo,
            'reference_no' => $checkNo,
            'workflow_status' => 'verified',
            'status' => Expense::STATUS_FOR_WORKFLOW['verified'],
            'submitted_at' => $record->routed_at,
            'verified_by' => $actor->id,
            'verified_at' => now(),
            'remarks' => 'Check ' . $checkNo . ' issued ' . $dateIssued . '; recorded by ' . $actor->name . '.',
        ];

        if ($kind === self::KIND_PURCHASE_REQUEST) {
            return $common + [
                'source' => Expense::SOURCE_PURCHASE_REQUEST,
                'purchase_request_id' => $record->id,
                'recorded_by' => $record->requested_by ?: $actor->id,
                'payee' => $record->supplier,
                'description' => $record->description,
            ];
        }

        $people = Payroll::query()->where('payroll_batch_id', $record->id)->where('lib_category_id', $row['lib_category_id'])->count();

        return $common + [
            'source' => Expense::SOURCE_PAYROLL,
            'payroll_batch_id' => $record->id,
            'recorded_by' => $record->prepared_by ?: $actor->id,
            'payee' => 'Personnel per payroll ' . $record->reference(),
            'description' => 'Payroll ' . $record->monthLabel() . ' (' . $people . ' ' . ($people === 1 ? 'person' : 'people') . ')',
        ];
    }

    private function clean(?string $text): ?string
    {
        $text = trim((string) $text);

        return $text === '' ? null : $text;
    }

    /** The Project Leader and Finance/Admin of the project: routing started, check issued. */
    private function notifyWatchers(Model $record, string $event, User $actor): void
    {
        $record->loadMissing('project');
        $kind = $this->kind($record);
        $what = $kind === self::KIND_PURCHASE_REQUEST
            ? 'purchase request ' . $record->reference() . ' "' . $record->description . '"'
            : 'payroll ' . $record->reference() . ' (' . $record->monthLabel() . ')';
        $amount = $event === 'check_issued'
            ? round((float) Expense::query()->where($kind === self::KIND_PAYROLL ? 'payroll_batch_id' : 'purchase_request_id', $record->id)->where('check_no', $record->check_no)->sum('amount'), 2)
            : round((float) collect($this->amounts($record))->sum('amount'), 2);
        $money = '₱' . number_format($amount, 2);

        [$title, $message] = $event === 'routing_started'
            ? ['Routing started', "{$actor->name} started routing {$what} ({$money}). It is now at " . RoutingStep::officeLabel($record->current_office) . '.']
            : ['Check issued', "{$actor->name} recorded check {$record->check_no} ({$money}, issued {$record->date_issued?->format('M j, Y')}) for {$what}. It is now spent."];

        $recipients = $this->projectMembers((int) $record->project_id, 'project-leader')
            ->merge($this->projectMembers((int) $record->project_id, 'finance-admin'))
            ->unique('id')->values();

        $this->notifyUsers($recipients, new WorkflowNotification([
            'kind' => $kind,
            'event' => $event,
            'title' => $title,
            'message' => $message,
            $kind === self::KIND_PAYROLL ? 'payroll_batch_id' : 'purchase_request_id' => $record->id,
            'project_id' => $record->project_id,
            'project' => $record->project?->title,
            'actor' => $actor->name,
            'reason' => null,
            'amount' => $amount,
            // The List of disbursements: its "In routing" tab while it moves
            // through the offices, the list itself once the check is issued.
            'link' => '/disbursements?project=' . $record->project_id . ($event === 'routing_started' ? '&tab=routing' : ''),
        ]), $actor);
    }

    /**
     * The Cashier has it: the routing is done and only the check is left.
     * The Project Leader is told, with a link to the record itself.
     */
    private function notifyRoutingDone(Model $record, User $actor): void
    {
        $record->loadMissing('project');
        $kind = $this->kind($record);
        $what = $kind === self::KIND_PURCHASE_REQUEST
            ? 'purchase request ' . $record->reference() . ' "' . $record->description . '"'
            : 'payroll ' . $record->reference() . ' (' . $record->monthLabel() . ')';
        $amount = round((float) collect($this->amounts($record))->sum('amount'), 2);

        $this->notifyUsers($this->projectMembers((int) $record->project_id, 'project-leader'), new WorkflowNotification([
            'kind' => $kind,
            'event' => 'routing_completed',
            'title' => 'Routing completed',
            'message' => "{$actor->name} recorded that the Cashier received {$what} (₱" . number_format($amount, 2) . '). Only the check is left.',
            $kind === self::KIND_PAYROLL ? 'payroll_batch_id' : 'purchase_request_id' => $record->id,
            'project_id' => $record->project_id,
            'project' => $record->project?->title,
            'actor' => $actor->name,
            'reason' => null,
            'amount' => $amount,
            'link' => RecordLinks::record($record),
        ]), $actor);
    }

    protected function stageLabels(): array
    {
        return self::LABELS;
    }

    protected function noun(): string
    {
        return 'document';
    }

    /** "purchase request" or "payroll", by the record. */
    protected function nounFor(Model $record): string
    {
        return match (true) {
            $record instanceof PurchaseRequest => 'purchase request',
            $record instanceof PayrollBatch => 'payroll',
            default => $this->noun(),
        };
    }

    /** What to do next, where the general message would not say it. */
    protected function stageMessage(string $stage, string $verb, string $noun): ?string
    {
        if ($stage === 'draft' && $verb === 'paid') {
            return "This {$noun} is still a draft. Record the first office before entering the check.";
        }
        if ($stage === 'draft' && $verb === 'sent back to draft') {
            return "This {$noun} is already a draft.";
        }

        return null;
    }
}

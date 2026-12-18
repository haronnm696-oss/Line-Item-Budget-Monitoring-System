<?php

namespace App\Services;

use App\Models\Expense;
use App\Models\Project;
use App\Models\LibCategory;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Models\User;
use App\Notifications\WorkflowNotification;
use App\Services\Concerns\RunsWorkflow;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * Purchase requests (MSU Purchase Request form): the Research Assistant
 * makes, edits and deletes a draft here. There is no approval in the
 * system: the request is then routed through the offices and paid by the
 * Cashier's check (DisbursementRoutingService: routing, back to draft,
 * cancel, check). The Research Assistant may fill in the PR, SAI and ALOBS
 * numbers and dates (setNumbers(), optional).
 *
 * A request has one or more items, each charged to its own MOOE line item
 * (Personal Services are paid through Payroll only). Estimated cost =
 * quantity x unit cost, computed here; the request total is the sum.
 *
 * Older requests keep their stages: submitted / endorsed / returned were
 * converted to draft or routing (RoutingConversionService); fulfilled and
 * cancelled ones stay as they are. An expense recorded by hand may still be
 * linked to the open items of an approved request (fulfil() / release())
 * until manual expenses are removed. Items are Open, Linked or Paid; the
 * label follows them ("Partly fulfilled", "Fulfilled", label()).
 *
 * One audit entry per change.
 */
class PurchaseRequestService
{
    use RunsWorkflow;

    public const LABELS = [
        'draft' => 'Draft',
        'submitted' => 'Submitted',
        'endorsed' => 'Approved by Project Leader',
        'returned' => 'Returned',
        'fulfilled' => 'Fulfilled',
        'cancelled' => 'Cancelled',
        // Document routing (DisbursementRoutingService).
        'routing' => 'In routing',
        'paid' => 'Paid (check issued)',
    ];

    /** Label of an endorsed request that skipped the Project Leader step (made by the Project Leader). */
    public const NO_LEADER_STEP = 'Approved without Project Leader step (made by the Project Leader)';

    /** Who makes purchase requests (Finance/Admin only reads them). */
    private const ENCODERS = ['research-assistant'];

    public const PARTLY_FULFILLED = 'Partly fulfilled';
    public const CANCELLED_PARTLY = 'Cancelled (partly fulfilled)';

    /**
     * The stage label of one request. After approval it follows the items
     * (PurchaseRequest::fulfilment()): "Fulfilled" when every item is paid,
     * "Partly fulfilled" while some items have an expense (linked or paid)
     * and not all are paid, "Cancelled (partly fulfilled)" for a cancelled
     * request whose items kept their expenses.
     */
    public static function label(PurchaseRequest $request): string
    {
        $status = $request->workflow_status;
        if (in_array($status, ['endorsed', 'fulfilled', 'cancelled'], true)) {
            $fulfilment = $request->fulfilment();
            if ($status === 'cancelled') {
                return $fulfilment === 'none' ? self::LABELS['cancelled'] : self::CANCELLED_PARTLY;
            }
            if ($fulfilment === 'full') {
                return self::LABELS['fulfilled'];
            }
            if ($fulfilment === 'partial') {
                return self::PARTLY_FULFILLED;
            }
        }
        if ($status === 'endorsed' && $request->pl_reviewed_by === null) {
            return self::NO_LEADER_STEP;
        }

        return self::LABELS[$status] ?? (string) $status;
    }
    private const EDITABLE = ['draft', 'returned'];

    /**
     * Funder by default; the counterpart only on a line item that has one.
     * $fallback: a kept source that no longer fits the line item goes back
     * to the funder instead of failing.
     */
    private function fundingSource($lineItemId, ?string $requested, bool $fallback = false): string
    {
        $item = $lineItemId ? \App\Models\LibCategory::find($lineItemId) : null;
        if (! $item) {
            return \App\Models\LibCategory::SOURCE_FUNDER;
        }
        if ($fallback && ! $item->hasCounterpart()) {
            return \App\Models\LibCategory::SOURCE_FUNDER;
        }

        return $item->resolveFundingSource($requested);
    }
    /**
     * $data: description (purpose), supplier, funding_source and items
     * (each: lib_category_id, quantity, unit, description, unit_cost).
     */
    public function create(Project $project, array $data, User $actor): PurchaseRequest
    {
        $this->requireRole($project, $actor, self::ENCODERS, 'Only a Research Assistant of this project can create purchase requests.');
        app(LibApprovalService::class)->requireApproved($project, 'Purchase requests');
        app(ProjectLifecycleService::class)->requireOpenForSpending($project);
        $items = array_values($data['items'] ?? []);
        $this->requireMooe($project->id, $items);

        $request = AuditLogger::transaction(function () use ($project, $data, $actor, $items) {
            $requested = $data['funding_source'] ?? null;
            $request = PurchaseRequest::create(array_merge(array_intersect_key($data, array_flip(['description', 'supplier'])), [
                'project_id' => $project->id,
                'requested_by' => $actor->id,
                'workflow_status' => 'draft',
                'funding_source' => $this->requestSource($items, $requested),
            ], $this->summary($items)));
            $this->writeItems($request, $items, $requested);
            AuditLogger::write('created', $request, [], $this->snapshot($request->fresh()), $actor);

            return $request->fresh();
        });

        // The Project Leader sees what the Research Assistant adds.
        $this->notify($this->projectMembers((int) $request->project_id, 'project-leader'), $request, 'created', $actor);

        return $request;
    }

    public function update(PurchaseRequest $request, array $data, User $actor): PurchaseRequest
    {
        $this->requireRole($request->project, $actor, self::ENCODERS, 'Only a Research Assistant of this project can edit purchase requests.');
        $this->requireRequester($request, $actor, 'edit');
        $this->requireState($request, self::EDITABLE, 'edited');

        return AuditLogger::transaction(function () use ($request, $data, $actor) {
            $locked = $this->lockRecord($request);
            $this->requireState($locked, self::EDITABLE, 'edited');
            $old = $this->snapshot($locked);
            $requested = array_key_exists('funding_source', $data) ? $data['funding_source'] : $locked->funding_source;
            // A kept source that no longer fits goes back to the funder; one asked for must fit.
            $fallback = ! array_key_exists('funding_source', $data);

            $items = array_key_exists('items', $data)
                ? array_values($data['items'])
                : (array_key_exists('funding_source', $data) ? $this->itemsAsInput($locked) : null);
            $changes = array_intersect_key($data, array_flip(['description', 'supplier']));
            if ($items !== null) {
                $this->requireMooe((int) $locked->project_id, $items);
                $changes = array_merge($changes, $this->summary($items), [
                    'funding_source' => $this->requestSource($items, $requested, $fallback),
                ]);
            }
            $locked->update($changes);
            if ($items !== null) {
                $this->writeItems($locked, $items, $requested);
            }
            AuditLogger::write('updated', $locked, $old, $this->snapshot($locked->fresh()), $actor);

            return $locked->fresh();
        });
    }

    public function delete(PurchaseRequest $request, User $actor): void
    {
        $this->requireRole($request->project, $actor, self::ENCODERS, 'Only a Research Assistant of this project can delete purchase requests.');
        $this->requireRequester($request, $actor, 'delete');
        $this->requireState($request, ['draft'], 'deleted');

        AuditLogger::transaction(function () use ($request, $actor) {
            $locked = $this->lockRecord($request);
            $this->requireState($locked, ['draft'], 'deleted');
            $old = $this->snapshot($locked);
            $locked->delete(); // soft delete
            AuditLogger::write('deleted', $locked, $old, [], $actor);
        });
    }

    // ---------------------------------------------------------------- older approved requests

    /**
     * Link an expense to items of an approved request: $itemIds are the
     * ticked items (all open, all on the expense's line item). Without
     * $itemIds every open item on the expense's line item is taken (the
     * older API). The expense amount may not exceed the ticked items' total;
     * a lower amount (the actual receipt) releases the difference. The
     * request becomes fulfilled once no item is open. One audit entry. Runs
     * inside the caller's transaction; the caller sends notifyFulfilled()
     * after the commit.
     *
     * @param  array<int, int>|null  $itemIds
     */
    public function fulfil(PurchaseRequest $request, Expense $expense, User $actor, ?array $itemIds = null): PurchaseRequest
    {
        $locked = $this->lockRecord($request);
        $lines = $locked->lineItemIds();
        $line = (int) $expense->lib_category_id;

        if ((int) $locked->project_id !== (int) $expense->project_id || ! in_array($line, $lines, true)) {
            throw ValidationException::withMessages([
                'purchase_request_id' => ['Link an approved purchase request of the same project and line item.'],
            ]);
        }
        if ($locked->workflow_status !== PurchaseRequest::OPEN_APPROVED) {
            $label = strtolower(self::LABELS[$locked->workflow_status] ?? $locked->workflow_status);
            throw ValidationException::withMessages([
                'purchase_request_id' => ["Only an approved purchase request can be linked; this one is {$label}."],
            ]);
        }

        $items = $locked->storedItems()->load('libCategory');
        $chosen = $itemIds === null
            ? $items->filter(fn ($item) => ! $item->expense_id && (int) $item->lib_category_id === $line)
            : $this->tickedItems($items, $itemIds, $line);
        if ($chosen->isEmpty()) {
            throw ValidationException::withMessages([
                'purchase_request_id' => [count($lines) > 1
                    ? "This purchase request's items on this line item are already linked to another expense."
                    : 'This purchase request is already linked to another expense.'],
            ]);
        }
        $this->requireWithinItems((float) $expense->amount, (float) $chosen->sum('estimated_cost'));

        PurchaseRequestItem::query()->whereKey($chosen->modelKeys())->update(['expense_id' => $expense->id]);
        $linked = ['expense_id' => $expense->id, 'items' => $chosen->pluck('description')->implode('; ')];

        if ($items->contains(fn ($item) => ! $item->expense_id && ! $chosen->contains('id', $item->id))) {
            AuditLogger::write('linked', $locked, ['expense_id' => null], $linked, $actor, 'An expense was linked to some items; the other items are still open.');

            return $locked->fresh();
        }

        $old = $locked->only(['workflow_status', 'fulfilled_at', 'fulfilled_by']);
        $locked->update(['workflow_status' => 'fulfilled', 'fulfilled_at' => now(), 'fulfilled_by' => $actor->id]);
        AuditLogger::write('fulfilled', $locked, $old + ['expense_id' => null], $locked->fresh()->only(array_keys($old)) + $linked, $actor);

        return $locked->fresh();
    }

    /**
     * The expense amount of a linked expense may not exceed the total of the
     * items it pays (it may be lower: the actual receipt amount).
     */
    public function requireWithinItems(float $amount, float $itemsTotal): void
    {
        if (round($amount, 2) > round($itemsTotal, 2)) {
            throw ValidationException::withMessages(['amount' => [sprintf(
                'The amount (₱%s) is more than the ₱%s of the purchase request items it pays. Enter the receipt amount, at most the items\' total.',
                number_format($amount, 2),
                number_format($itemsTotal, 2)
            )]]);
        }
    }

    /** Total estimated cost of the items an expense pays. */
    public static function linkedItemsTotal(Expense $expense): float
    {
        return round((float) PurchaseRequestItem::query()->where('expense_id', $expense->id)->sum('estimated_cost'), 2);
    }

    /**
     * The ticked items: all of this request, all open, all on one line item,
     * and that line item is the expense's.
     */
    private function tickedItems(Collection $items, array $itemIds, int $line): Collection
    {
        $ids = array_values(array_unique(array_map('intval', $itemIds)));
        $chosen = $items->filter(fn ($item) => in_array((int) $item->id, $ids, true))->values();
        if ($ids === [] || $chosen->count() !== count($ids)) {
            throw ValidationException::withMessages(['purchase_request_item_ids' => ['Tick items of this purchase request.']]);
        }
        $taken = $chosen->first(fn ($item) => $item->expense_id);
        if ($taken) {
            throw ValidationException::withMessages(['purchase_request_item_ids' => ["“{$taken->description}” is already linked to an expense."]]);
        }
        $chosenLines = $chosen->pluck('lib_category_id')->map(fn ($id) => (int) $id)->unique();
        if ($chosenLines->count() > 1) {
            $other = $chosen->first(fn ($item) => (int) $item->lib_category_id !== (int) $chosen->first()->lib_category_id);
            throw ValidationException::withMessages(['purchase_request_item_ids' => [
                'All ticked items must be on one line item. Record a separate expense for ' . ($other->libCategory?->line_item_name ?? 'the other line item') . '.',
            ]]);
        }
        if ($chosenLines->first() !== $line) {
            throw ValidationException::withMessages(['lib_category_id' => [
                'The ticked items are charged to ' . ($chosen->first()->libCategory?->line_item_name ?? 'another line item') . '; record the expense on that line item.',
            ]]);
        }

        return $chosen;
    }

    public function notifyFulfilled(PurchaseRequest $request, Expense $expense, User $actor): void
    {
        $this->notify($this->projectMembers($request->project_id, 'project-leader'), $request, 'fulfilled', $actor, null, $expense);
    }

    /**
     * The linked draft / returned expense was deleted: its items are open
     * again (and, on an approved or fulfilled request, held as pending once
     * more; a cancelled request holds nothing). A fulfilled request is open
     * again. One audit entry. Runs inside the caller's transaction.
     */
    public function release(PurchaseRequest $request, Expense $expense, User $actor): void
    {
        $locked = $this->lockRecord($request);
        $freed = PurchaseRequestItem::query()->where('expense_id', $expense->id)->update(['expense_id' => null]);
        if ($locked->workflow_status !== 'fulfilled') {
            if ($freed > 0) {
                AuditLogger::write('unlinked', $locked, ['expense_id' => $expense->id], ['expense_id' => null], $actor, 'The linked expense was deleted; its items are open again.');
            }

            return;
        }

        $old = $locked->only(['workflow_status', 'fulfilled_at', 'fulfilled_by']);
        $locked->update(['workflow_status' => PurchaseRequest::OPEN_APPROVED, 'fulfilled_at' => null, 'fulfilled_by' => null]);
        AuditLogger::write('reopened', $locked, $old + ['expense_id' => $expense->id], $locked->fresh()->only(array_keys($old)) + ['expense_id' => null], $actor, 'The linked expense was deleted.');
    }

    /**
     * The Research Assistant who made the request may fill in the PR No.,
     * SAI No. and ALOBS No. (and dates), all optional, at any stage before
     * it is closed (draft, in routing, paid; older approved or fulfilled
     * requests too). One audit entry.
     */
    public function setNumbers(PurchaseRequest $request, array $data, User $actor): PurchaseRequest
    {
        $this->requireRole($request->project, $actor, self::ENCODERS, 'Only a Research Assistant of this project can set the PR, SAI and ALOBS numbers.');
        $this->requireRequester($request, $actor, 'set the numbers of');
        $allowed = ['draft', 'returned', PurchaseRequest::ROUTING, PurchaseRequest::PAID, PurchaseRequest::OPEN_APPROVED, 'fulfilled'];
        $this->requireState($request, $allowed, 'given PR, SAI or ALOBS numbers');

        return AuditLogger::transaction(function () use ($request, $data, $actor, $allowed) {
            $locked = $this->lockRecord($request);
            $this->requireState($locked, $allowed, 'given PR, SAI or ALOBS numbers');
            $old = $this->numbers($locked);
            $locked->update(array_intersect_key($data, array_flip(PurchaseRequest::NUMBER_FIELDS)));
            AuditLogger::write('updated', $locked, $old, $this->numbers($locked->fresh()), $actor);

            return $locked->fresh();
        });
    }

    // ---------------------------------------------------------------- items

    /** Quantity x unit cost, computed in centavos so it never drifts. */
    public static function cost(int $quantity, $unitCost): float
    {
        return round(((int) round((float) $unitCost * 100)) * $quantity / 100, 2);
    }

    /** The request's summary columns from its items. */
    private function summary(array $items): array
    {
        $cents = 0;
        $quantity = 0;
        foreach ($items as $item) {
            $cents += (int) round($this->itemCost($item) * 100);
            $quantity += (int) $item['quantity'];
        }

        return [
            'estimated_amount' => round($cents / 100, 2),
            'quantity' => max(1, $quantity),
            'lib_category_id' => (int) ($items[0]['lib_category_id'] ?? 0),
        ];
    }

    /** Computed, except a migrated item keeps its stored cost exactly. */
    private function itemCost(array $item): float
    {
        return ! empty($item['keep_cost'])
            ? round((float) $item['estimated_cost'], 2)
            : self::cost((int) $item['quantity'], $item['unit_cost']);
    }

    /**
     * The request-level source as asked: the counterpart only when an item's
     * line item has one. With $fallback (a kept choice) a source that no
     * longer fits goes back to the funder instead of failing.
     */
    private function requestSource(array $items, ?string $requested, bool $fallback = false): string
    {
        if ($requested === null || $requested === '' || $requested === LibCategory::SOURCE_FUNDER) {
            return LibCategory::SOURCE_FUNDER;
        }
        foreach ($items as $item) {
            if ($this->fundingSource($item['lib_category_id'] ?? null, $requested, true) === $requested) {
                return $requested;
            }
        }
        if ($fallback) {
            return LibCategory::SOURCE_FUNDER;
        }

        // Fails with the line item's own message ("no counterpart").
        return $this->fundingSource($items[0]['lib_category_id'] ?? null, $requested);
    }

    /** Replace the request's items; each draws on the asked source when its line item has it. */
    private function writeItems(PurchaseRequest $request, array $items, ?string $requested): void
    {
        $request->items()->delete();
        foreach (array_values($items) as $index => $item) {
            PurchaseRequestItem::create([
                'purchase_request_id' => $request->id,
                'lib_category_id' => (int) $item['lib_category_id'],
                'funding_source' => $this->fundingSource($item['lib_category_id'], $requested, true),
                'quantity' => (int) $item['quantity'],
                'unit' => $item['unit'],
                'description' => trim((string) $item['description']),
                'unit_cost' => round((float) $item['unit_cost'], 2),
                'estimated_cost' => $this->itemCost($item),
                'sort_order' => $index,
            ]);
        }
    }

    /** The stored items as input rows (migrated estimated costs are kept exactly). */
    private function itemsAsInput(PurchaseRequest $request): array
    {
        return $request->lineItems()->map(fn (PurchaseRequestItem $item) => [
            'lib_category_id' => (int) $item->lib_category_id,
            'quantity' => (int) $item->quantity,
            'unit' => $item->unit,
            'description' => $item->description,
            'unit_cost' => (float) $item->unit_cost,
            'estimated_cost' => (float) $item->estimated_cost,
            'keep_cost' => true,
        ])->values()->all();
    }

    public const MOOE_ONLY = 'Personal Services (PS) are paid through Payroll. Choose a MOOE line item for this item.';

    /**
     * Purchase requests are MOOE only: every PS line item (honoraria or not)
     * is paid through Payroll. A line item of another project is refused by
     * validation before this.
     */
    private function requireMooe(int $projectId, array $items): void
    {
        $ids = array_map(fn ($item) => (int) ($item['lib_category_id'] ?? 0), array_values($items));
        $types = LibCategory::query()->where('project_id', $projectId)->whereIn('id', $ids)->pluck('category_type', 'id');
        foreach ($ids as $index => $id) {
            if (($types[$id] ?? null) === 'PS') {
                throw ValidationException::withMessages(["items.{$index}.lib_category_id" => [self::MOOE_ONLY]]);
            }
        }
    }

    private function numbers(PurchaseRequest $request): array
    {
        return collect(PurchaseRequest::NUMBER_FIELDS)
            ->mapWithKeys(fn ($field) => [$field => $request->{$field} instanceof \DateTimeInterface ? $request->{$field}->format('Y-m-d') : $request->{$field}])
            ->all();
    }

    protected function stageLabels(): array
    {
        return self::LABELS;
    }

    protected function noun(): string
    {
        return 'purchase request';
    }

    /** A request belongs to its maker: only they edit, delete or number it. */
    private function requireRequester(PurchaseRequest $request, User $actor, string $verb): void
    {
        if ((int) $request->requested_by !== (int) $actor->id) {
            abort(403, "You can only {$verb} purchase requests you made.");
        }
    }

    private function snapshot(PurchaseRequest $request): array
    {
        return $request->only(['project_id', 'lib_category_id', 'funding_source', 'description', 'quantity', 'estimated_amount', 'supplier', 'workflow_status'])
            + ['items' => $request->lineItems()->map(fn (PurchaseRequestItem $item) => sprintf(
                '%d %s %s @ %s = %s',
                $item->quantity, $item->unit, $item->description,
                number_format((float) $item->unit_cost, 2), number_format((float) $item->estimated_cost, 2)
            ))->implode('; ')];
    }

    private function notify(Collection $recipients, PurchaseRequest $request, string $event, User $actor, ?string $reason = null, ?Expense $expense = null): void
    {
        $request->loadMissing('project');
        $count = $request->lineItems()->count();
        [$title, $message] = match ($event) {
            'created' => ['Purchase request added', "{$actor->name} made purchase request {$request->reference()} \"{$request->description}\": {$count} " . ($count === 1 ? 'item' : 'items') . ', ₱' . number_format((float) $request->estimated_amount, 2) . '.'],
            'fulfilled' => ['Purchase request fulfilled', "{$actor->name} recorded an expense (₱" . number_format((float) $expense?->amount, 2) . ") that fulfils the purchase request: {$request->description}."],
        };

        $this->notifyUsers($recipients, new WorkflowNotification([
            'kind' => 'purchase_request',
            'event' => $event,
            'title' => $title,
            'message' => $message,
            'purchase_request_id' => $request->id,
            'project_id' => $request->project_id,
            'project' => $request->project?->title,
            'actor' => $actor->name,
            'reason' => $reason,
            // A new request opens its own panel; older events keep their link.
            'link' => $event === 'created'
                ? \App\Support\RecordLinks::record($request)
                : '/purchase-requests?project=' . $request->project_id . '&request=' . $request->id,
        ]), $actor);
    }
}

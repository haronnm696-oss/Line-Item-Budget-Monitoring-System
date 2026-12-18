<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\LibCategory;
use App\Models\Liquidation;
use App\Models\Project;
use App\Models\ProjectTranche;
use App\Models\ProjectUser;
use App\Models\Role;
use App\Models\User;
use App\Support\ExpenseGroups;
use App\Support\LineItemComputation;
use App\Support\ManilaClock;
use App\Support\ReleaseWording;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Project set-up: details and Project Leader and the planned tranches
 * (Program Leader), and the Line-Item Budget (PS and MOOE), which the
 * project's Project Leader prepares while the LIB is Draft or Returned
 * (LibApprovalService). Every call writes
 * exactly one audit entry (the model observers are muted inside
 * AuditLogger::transaction), and nothing is written when nothing changes.
 *
 * Rules:
 * - Line items never add up to more than the project's total budget.
 * - A line item with any expense, payroll row or purchase request cannot be
 *   removed, its category cannot change, and its amount cannot go below what
 *   is spent plus pending on it.
 * - After the project's first verified expense, allocated amounts of
 *   existing line items change only through a realignment request.
 * - Tranches are edited or removed only while not released and with no
 *   pending fund release request; releasing stays in that approval.
 */
class ProjectSetupService
{
    public const REALIGNMENT_ONLY = 'This project already has paid expenses or recorded payroll. Change allocated amounts through a realignment request.';

    public function __construct(private ProjectFinancialService $financials, private LibApprovalService $lib)
    {
    }

    // ---------------------------------------------------------------- project

    public function createProject(array $data, User $actor): Project
    {
        $leader = $this->leaderOrFail($data['project_leader_id']);
        $this->requireGrantWithinBudget($data, (float) $data['total_approved_budget']);

        $project = AuditLogger::transaction(function () use ($data, $leader, $actor) {
            // Every NOT NULL column is set here, so the insert never relies on a
            // database default (production MySQL runs in strict mode). The
            // counterpart comes from the line items, and a new project has none
            // yet: 0. The grant is 0 (not entered) unless the MOA section sent one.
            $project = Project::create(array_merge([
                'title' => $data['title'],
                'code' => $data['code'],
                'funding_agency_id' => $data['funding_agency_id'],
                'funder_reference' => $data['funder_reference'] ?? null,
                'total_approved_budget' => $data['total_approved_budget'],
                'implementing_agency_counterpart' => 0,
                'funding_agency_amount' => 0,
                'start_date' => $data['start_date'],
                'end_date' => $data['end_date'],
                // The Project Leader prepares the LIB and submits it (LibApprovalService).
                'lib_status' => Project::LIB_DRAFT,
            ], $this->moaValues($data)));
            // One active project per Project Leader (rolls the insert back when refused).
            ProjectLeaderRule::ensureCanLead($leader, $project);
            $this->setLeader($project, $leader);

            AuditLogger::write('created', $project, [], $this->projectSnapshot($project->fresh()), $actor);

            return $project->fresh();
        });

        // After the commit: the Project Leader prepares the LIB.
        $this->lib->notifyPrepare($project, $leader, $actor);

        return $project;
    }

    /**
     * The MOA fields present in $data; blank text is stored as null. The
     * grant amount (funding_agency_amount) is stored as 0 when blank, which
     * means "not entered".
     */
    private function moaValues(array $data): array
    {
        $values = array_map(
            fn ($value) => ($value = trim((string) $value)) === '' ? null : $value,
            array_intersect_key($data, array_flip(Project::MOA_FIELDS))
        );
        if (array_key_exists('funding_agency_amount', $data)) {
            $values['funding_agency_amount'] = round((float) ($data['funding_agency_amount'] ?? 0), 2);
        }

        return $values;
    }

    /** The grant from the funder cannot be more than the project's total budget. */
    private function requireGrantWithinBudget(array $data, float $budget): void
    {
        $grant = round((float) ($data['funding_agency_amount'] ?? 0), 2);
        if ($grant > round($budget, 2)) {
            throw ValidationException::withMessages(['funding_agency_amount' => [
                'The grant amount (₱' . number_format($grant, 2) . ') cannot be more than the total budget (₱' . number_format($budget, 2) . ').',
            ]]);
        }
    }

    /** Funder, funder reference, period, total budget, Project Leader, the MOA fields and the printed Form B fields. */
    public function updateProject(Project $project, array $data, User $actor): Project
    {
        $leader = array_key_exists('project_leader_id', $data) ? $this->leaderOrFail($data['project_leader_id']) : null;

        return AuditLogger::transaction(function () use ($project, $data, $leader, $actor) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            $old = $this->projectSnapshot($locked);
            $wasActive = ProjectLeaderRule::isActive($locked);
            $currentLeaderIds = ProjectLeaderRule::leadersOf($locked)->pluck('id')->map(fn ($id) => (int) $id)->all();
            $this->lib->requireMoneyEditable($locked, $data);
            $this->requireValidPeriod($locked, $data);

            if (array_key_exists('total_approved_budget', $data)) {
                $allocated = (float) $locked->libCategories()->sum('allocated_amount');
                if ((float) $data['total_approved_budget'] + 0.001 < $allocated) {
                    throw ValidationException::withMessages(['total_approved_budget' => [
                        'The total budget cannot be less than the line items already allocated (₱' . number_format($allocated, 2) . ').',
                    ]]);
                }
            }

            if (array_key_exists('funding_agency_amount', $data) || array_key_exists('total_approved_budget', $data)) {
                $this->requireGrantWithinBudget(
                    ['funding_agency_amount' => array_key_exists('funding_agency_amount', $data) ? $data['funding_agency_amount'] : $locked->funding_agency_amount],
                    (float) ($data['total_approved_budget'] ?? $locked->total_approved_budget)
                );
            }

            $print = array_map(
                fn ($value) => ($value = trim((string) $value)) === '' ? null : $value,
                array_intersect_key($data, array_flip(array_merge(Project::formBPrintFields(), Project::purchaseRequestPrintFields())))
            );
            $locked->update(array_intersect_key($data, array_flip([
                'funding_agency_id', 'funder_reference', 'start_date', 'end_date', 'total_approved_budget',
            ])) + $print + $this->moaValues($data));
            // One active project per Project Leader: a new leader is checked
            // (keeping the same leader is not a new assignment), and so is the
            // leader of a completed project that the new dates make active again.
            $changesLeader = $leader && $currentLeaderIds !== [(int) $leader->id];
            if ($changesLeader) {
                ProjectLeaderRule::ensureCanLead($leader, $locked->fresh());
            } else {
                ProjectLeaderRule::ensureCanReactivate($locked->fresh(), $wasActive);
            }
            if ($leader) {
                $this->setLeader($locked, $leader);
            }

            AuditLogger::write('updated', $locked, $old, $this->projectSnapshot($locked->fresh()), $actor);

            return $locked->fresh();
        });
    }

    /**
     * The period after a partial update stays valid:
     *  - a start date sent alone must be before the stored end date;
     *  - a start date can never be after the recorded extended end date;
     *  - with an extension recorded, the end date must stay before the
     *    extended end date (currentEndDate() would otherwise be earlier
     *    than end_date). Moving the end further is a new extension.
     */
    private function requireValidPeriod(Project $project, array $data): void
    {
        $sendsStart = array_key_exists('start_date', $data);
        $sendsEnd = array_key_exists('end_date', $data);
        if (! $sendsStart && ! $sendsEnd) {
            return;
        }
        $start = $sendsStart ? Carbon::parse($data['start_date'])->startOfDay() : $project->start_date;
        $end = $sendsEnd ? Carbon::parse($data['end_date'])->startOfDay() : $project->end_date;
        $extended = $project->extended_end_date;

        if ($sendsStart && ! $sendsEnd && $end && $start->gte($end)) {
            throw ValidationException::withMessages(['start_date' => [
                'The start date must be before the end date (' . $end->format('M j, Y') . ').',
            ]]);
        }
        if ($sendsStart && $extended && $start->gt($extended)) {
            throw ValidationException::withMessages(['start_date' => [
                'The start date cannot be after the extended end date (' . $extended->format('M j, Y') . ').',
            ]]);
        }
        if ($sendsEnd && $extended && $end->gte($extended)) {
            throw ValidationException::withMessages(['end_date' => [
                'The end date must be before the extended end date (' . $extended->format('M j, Y') . '). '
                . 'To move the end date later, record a new extension in the Project status card.',
            ]]);
        }
    }

    // ---------------------------------------------------------------- line items

    /**
     * Line items are prepared by the project's Project Leader while the LIB
     * is Draft or Returned (LibApprovalService); after approval they change
     * only through a realignment request.
     */
    public function addLineItem(Project $project, array $data, User $actor): LibCategory
    {
        $this->lib->requireEditor($project, $actor);

        return AuditLogger::transaction(function () use ($project, $data, $actor) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            $this->lib->requireEditable($locked);

            $item = LibCategory::create($this->newLineItem($locked, $data));
            AuditLogger::write('created', $item, [], $this->lineItemSnapshot($item), $actor);

            return $item->fresh();
        });
    }

    /**
     * The attributes of a new line item, after every rule of an add: the
     * classification and its defaults, one name per place, the computation
     * (the funder share is computed here), a rate of ₱0 only with a
     * counterpart, and the total budget. `$data` is validated with
     * App\Support\LineItemRules. Throws a ValidationException naming the field.
     *
     * `$pending` holds new line items not saved yet (the earlier ready rows
     * of a Form B import, FormBImportService), checked like saved ones.
     * Nothing is written.
     */
    public function newLineItem(Project $project, array $data, array $pending = []): array
    {
        $name = trim((string) $data['line_item_name']);
        $fields = $this->classification($data);
        $this->requireUniqueName($project, $fields + ['line_item_name' => $name], null, $pending);
        $amounts = $this->amounts($data, null, $project);
        $pendingTotal = array_sum(array_map(fn (array $row) => (float) $row['implementing_agency_amount'] + (float) $row['funder_amount'], $pending));
        $this->requireWithinBudget($project, $amounts['implementing_agency_amount'] + $amounts['funder_amount'], null, $amounts['key'], $pendingTotal);

        return array_merge($fields, $amounts['computation'], [
            'project_id' => $project->id,
            'line_item_name' => $name,
            // Form B words the computation with it: "One (1) Project Leader @ …".
            'unit_description' => $name,
            'implementing_agency_amount' => $amounts['implementing_agency_amount'],
            'funder_amount' => $amounts['funder_amount'],
        ]);
    }

    /**
     * The attributes of a line item from a Form B import row
     * (FormBImportService) that is saved even though it still needs fixing:
     * the same classification and the same funder share (quantity x rate x
     * periods) as newLineItem, but a duplicate name, no amount or a
     * computation outside the dialog's limits is NOT refused here. Those are
     * the live checks of LibIssueService, which show the row red until it is
     * fixed and keep the LIB from being submitted. The total budget is a LIB
     * check too. `$data` passed LineItemRules except for those limits, so
     * every value can be stored. Nothing is written.
     */
    public function importedLineItem(Project $project, array $data): array
    {
        $name = trim((string) $data['line_item_name']);
        $filled = fn ($value) => $value !== null && $value !== '';
        $period = $filled($data['rate_period'] ?? null) ? $data['rate_period'] : null;
        $periods = $filled($data['periods'] ?? null) ? (int) $data['periods'] : null;
        $computation = [
            'quantity' => (int) $data['quantity'],
            'rate' => round((float) $data['rate'], 2),
            'rate_period' => $period,
            // One time is stored without periods, as checked() saves it; any
            // other count stays so the live check can show it.
            'periods' => $period === null && $periods === 1 ? null : $periods,
        ];

        return array_merge($this->classification($data), $computation, [
            'project_id' => $project->id,
            'line_item_name' => $name,
            'unit_description' => $name,
            'implementing_agency_amount' => round((float) ($data['implementing_agency_amount'] ?? 0), 2),
            'funder_amount' => (float) LineItemComputation::amount($computation),
        ]);
    }

    /**
     * Category, cost type and groups, with their defaults. Text is trimmed;
     * a standard group or sub-group typed in another case gets the list's
     * spelling (App\Support\ExpenseGroups). A group that is not in the list
     * is "Other" text, already limited by validation.
     */
    private function classification(array $data, ?LibCategory $current = null): array
    {
        $pick = fn (string $key, $default = null) => array_key_exists($key, $data) ? $data[$key] : ($current ? $current->{$key} : $default);
        $text = fn ($value) => ($value = trim((string) $value)) === '' ? null : $value;
        $category = $pick('category_type');
        $group = $text($pick('expense_group')) ?? trim((string) ($data['line_item_name'] ?? $current?->line_item_name));
        $group = ExpenseGroups::canonicalGroup($category, $group);
        $subgroup = $text($pick('expense_subgroup'));

        return [
            'category_type' => $category,
            'cost_type' => $pick('cost_type') ?: 'Direct',
            'expense_group' => $group,
            'expense_subgroup' => $subgroup !== null ? ExpenseGroups::canonicalSubgroup($group, $subgroup) : null,
        ];
    }

    /** The fields that set the amounts: the computation and the counterpart. */
    private const AMOUNT_INPUTS = ['quantity', 'rate', 'rate_period', 'periods', 'implementing_agency_amount'];

    /**
     * The two amounts after this change, or null when an edit sends none of
     * AMOUNT_INPUTS (the amounts stay).
     *
     * The funder share is ALWAYS quantity x rate x periods, computed here
     * from the stored computation merged with the sent fields and checked
     * as a whole (LineItemComputation::checked); a funder or allocated
     * amount sent by a client is never read. The counterpart is entered on
     * its own (blank = 0) and added to it: allocated = counterpart + funder.
     *
     * `key` is the field that error messages attach to; `computation` the
     * normalised quantity, rate, rate_period and periods to save.
     *
     * @return array{implementing_agency_amount: float, funder_amount: float, key: string, computation: array}|null
     */
    private function amounts(array $data, ?LibCategory $current, Project $project): ?array
    {
        $sentInputs = array_intersect_key($data, array_flip(self::AMOUNT_INPUTS));
        if ($current && $sentInputs === []) {
            return null;
        }
        $fields = ['quantity', 'rate', 'rate_period', 'periods'];
        $row = array_merge($current ? $current->only($fields) : [], array_intersect_key($data, array_flip($fields)));
        $computation = LineItemComputation::checked($row);

        $counterpart = array_key_exists('implementing_agency_amount', $data)
            ? round((float) ($data['implementing_agency_amount'] ?? 0), 2)
            : ($current ? round((float) $current->implementing_agency_amount, 2) : 0.0);
        $onlyCounterpartSent = array_keys($sentInputs) === ['implementing_agency_amount'];
        // Errors go to the counterpart field when only the counterpart was changed.
        $key = $onlyCounterpartSent ? 'implementing_agency_amount' : 'funder_amount';

        // A ₱0 rate is a counterpart-only item (e.g. Utilities funded only by
        // the implementing agency): it needs a counterpart above zero. A row
        // never has both shares at zero.
        $funder = LineItemComputation::amount($computation);
        if ($funder <= 0 && $counterpart <= 0) {
            $agency = ProjectFinancialService::sourceLabels($project)['implementing_agency'];
            throw ValidationException::withMessages([$onlyCounterpartSent ? 'implementing_agency_amount' : 'rate' => [
                "Enter a rate or an {$agency} counterpart funding amount.",
            ]]);
        }

        return [
            'implementing_agency_amount' => $counterpart,
            'funder_amount' => $funder,
            'key' => $key,
            'computation' => $computation,
        ];
    }

    public function updateLineItem(LibCategory $item, array $data, User $actor): LibCategory
    {
        $this->lib->requireEditor($item->project, $actor);

        return AuditLogger::transaction(function () use ($item, $data, $actor) {
            $project = Project::whereKey($item->project_id)->lockForUpdate()->firstOrFail();
            $this->lib->requireEditable($project);
            $locked = LibCategory::whereKey($item->id)->lockForUpdate()->firstOrFail();
            $old = $this->lineItemSnapshot($locked);
            $used = $this->isUsed($locked);

            $type = $data['category_type'] ?? $locked->category_type;
            if ($type !== $locked->category_type && $used) {
                throw ValidationException::withMessages(['category_type' => ['This line item already has expenses, payroll or purchase requests; its category cannot change.']]);
            }
            $name = array_key_exists('line_item_name', $data) ? trim((string) $data['line_item_name']) : $locked->line_item_name;
            $fields = $this->classification(['line_item_name' => $name] + $data, $locked);
            $identity = fn (array $f) => mb_strtolower(implode('|', [$f['category_type'], $f['cost_type'], $f['expense_group'], $f['expense_subgroup'], $f['line_item_name']]));
            if ($identity($fields + ['line_item_name' => $name]) !== $identity($this->classification([], $locked) + ['line_item_name' => $locked->line_item_name])) {
                $this->requireUniqueName($project, $fields + ['line_item_name' => $name], $locked->id);
            }

            $changes = $fields + ['line_item_name' => $name];
            // The Form B wording follows a renamed item when it was the item name.
            if ($name !== $locked->line_item_name && trim((string) $locked->unit_description) === trim((string) $locked->line_item_name)) {
                $changes['unit_description'] = $name;
            }
            $amounts = $this->amounts($data, $locked, $project);
            $changed = $amounts !== null && (
                round($amounts['implementing_agency_amount'], 2) !== round((float) $locked->implementing_agency_amount, 2)
                || round($amounts['funder_amount'], 2) !== round((float) $locked->funder_amount, 2)
            );
            if ($changed) {
                $key = $amounts['key'];
                if ($this->hasVerifiedSpending($project)) {
                    throw ValidationException::withMessages([$key => [self::REALIGNMENT_ONLY]]);
                }
                // Each source keeps at least what is spent and pending from it.
                $row = $this->financials->balancing($project, $locked->id)['line_items'][0] ?? null;
                $labels = ProjectFinancialService::sourceLabels($project);
                foreach (LibCategory::SOURCE_COLUMN as $source => $column) {
                    $bucket = $row['sources'][$source] ?? ['spent' => 0, 'pending' => 0];
                    $floor = round((float) $bucket['spent'] + (float) $bucket['pending'], 2);
                    if ($amounts[$column] + 0.001 < $floor) {
                        $message = 'The ' . ($source === LibCategory::SOURCE_COUNTERPART ? $labels['implementing_agency'] . ' counterpart' : $labels['funder'] . ' amount')
                            . ' cannot be less than what is already spent and pending from it on this line item (₱' . number_format($floor, 2) . ').';
                        throw ValidationException::withMessages([$column => [$message]]);
                    }
                }
                $this->requireWithinBudget($project, $amounts['implementing_agency_amount'] + $amounts['funder_amount'], $locked->id, $key);
            }
            if ($amounts !== null) {
                $changes += $amounts['computation'];
                $changes['implementing_agency_amount'] = $amounts['implementing_agency_amount'];
                $changes['funder_amount'] = $amounts['funder_amount'];
            }

            $locked->update($changes);
            AuditLogger::write('updated', $locked, $old, $this->lineItemSnapshot($locked->fresh()), $actor);

            return $locked->fresh();
        });
    }

    public function removeLineItem(LibCategory $item, User $actor): void
    {
        $this->lib->requireEditor($item->project, $actor);

        AuditLogger::transaction(function () use ($item, $actor) {
            $project = Project::whereKey($item->project_id)->lockForUpdate()->firstOrFail();
            $this->lib->requireEditable($project);
            $locked = LibCategory::whereKey($item->id)->lockForUpdate()->firstOrFail();
            if ($this->isUsed($locked)) {
                throw ValidationException::withMessages(['line_item' => ['This line item already has expenses, payroll or purchase requests, so it cannot be removed.']]);
            }
            $old = $this->lineItemSnapshot($locked);
            $locked->delete();
            AuditLogger::write('deleted', $locked, $old, [], $actor);
        });
    }

    // ---------------------------------------------------------------- tranches

    public function addTranche(Project $project, array $data, User $actor): ProjectTranche
    {
        return AuditLogger::transaction(function () use ($project, $data, $actor) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            $this->requireTranchesWithinBudget($locked, (float) $data['amount']);
            $sequence = (int) $locked->tranches()->max('sequence') + 1;

            $tranche = ProjectTranche::create([
                'project_id' => $locked->id,
                'sequence' => $sequence,
                // The number is assigned by the model (release_number); the name is only an optional milestone.
                'name' => trim((string) ($data['name'] ?? '')),
                'amount' => $data['amount'],
                'planned_release_date' => $data['planned_release_date'],
                'status' => 'upcoming',
            ]);
            AuditLogger::write('created', $tranche, [], $this->trancheSnapshot($tranche), $actor);

            return $tranche->fresh();
        });
    }

    /**
     * A project with no releases yet: Release 1 and Release 2 as 70% and
     * 30% of the funder total (centavos, the last takes the remainder).
     * Release 1 is planned on the project start date, Release 2 halfway
     * through the period; the Program Leader edits them as usual.
     *
     * @return array<int, ProjectTranche>
     */
    public function splitTranches(Project $project, User $actor, array $percents = [70, 30]): array
    {
        return AuditLogger::transaction(function () use ($project, $actor, $percents) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            if ($locked->tranches()->exists()) {
                throw ValidationException::withMessages(['tranche' => ['This project already has releases. Edit them instead.']]);
            }
            $total = $this->financials->funderTotal($locked);
            if ($total <= 0) {
                throw ValidationException::withMessages(['tranche' => ["Set the project's total budget first (Edit details)."]]);
            }

            $start = $locked->start_date?->copy() ?? ManilaClock::today();
            $end = $locked->end_date && $locked->end_date->gt($start) ? $locked->end_date : null;
            $dates = [$start, $end ? $start->copy()->addDays(intdiv($start->diffInDays($end), 2)) : $start->copy()->addMonths(6)];

            $created = [];
            foreach (self::splitAmounts($total, $percents) as $i => $amount) {
                // The second milestone names the actual number of the first
                // release, which can be above 1 on legacy data.
                $name = match ($i) {
                    0 => 'Upon signing of the MOA',
                    1 => 'Upon liquidation of ' . $created[0]->releaseLabel(),
                    default => '',
                };
                $tranche = ProjectTranche::create([
                    'project_id' => $locked->id,
                    'sequence' => $i + 1,
                    'name' => $name,
                    'amount' => $amount,
                    'planned_release_date' => ($dates[$i] ?? end($dates))->toDateString(),
                    'status' => 'upcoming',
                ]);
                AuditLogger::write('created', $tranche, [], $this->trancheSnapshot($tranche), $actor);
                $created[] = $tranche->fresh();
            }

            return $created;
        });
    }

    public function updateTranche(ProjectTranche $tranche, array $data, User $actor): ProjectTranche
    {
        return AuditLogger::transaction(function () use ($tranche, $data, $actor) {
            $project = Project::whereKey($tranche->project_id)->lockForUpdate()->firstOrFail();
            $locked = ProjectTranche::whereKey($tranche->id)->lockForUpdate()->firstOrFail();
            $this->requireOpenTranche($locked, 'changed');
            if (array_key_exists('amount', $data)) {
                $this->requireTranchesWithinBudget($project, (float) $data['amount'], $locked->id);
            }

            $old = $this->trancheSnapshot($locked);
            $changes = array_intersect_key($data, array_flip(['name', 'amount', 'planned_release_date']));
            // The name is only an optional milestone (users read "Release N"); the
            // column needs a value, so a cleared one is stored empty. The
            // release number never changes here.
            if (array_key_exists('name', $changes)) {
                $changes['name'] = trim((string) $changes['name']);
            }
            $locked->update($changes);
            AuditLogger::write('updated', $locked, $old, $this->trancheSnapshot($locked->fresh()), $actor);

            return $locked->fresh();
        });
    }

    public function removeTranche(ProjectTranche $tranche, User $actor): void
    {
        AuditLogger::transaction(function () use ($tranche, $actor) {
            $project = Project::whereKey($tranche->project_id)->lockForUpdate()->firstOrFail();
            $locked = ProjectTranche::whereKey($tranche->id)->lockForUpdate()->firstOrFail();
            $this->requireOpenTranche($locked, 'removed');
            if ($locked->isNumberPermanent()) {
                throw ValidationException::withMessages(['tranche' => ["This release's number is permanent because it was requested or released, so it cannot be removed."]]);
            }
            $old = $this->trancheSnapshot($locked);
            $locked->delete();
            // Its number was never requested or released: hand it back.
            ProjectTranche::recomputeLastReleaseNumber((int) $project->id);
            AuditLogger::write('deleted', $locked, $old, [], $actor);
        });
    }

    /**
     * Renumber every planned release 1, 2, … in planned-date order. Allowed
     * only while every release is still scheduled and none was ever named in
     * a fund release or liquidation request (and none was released); such a
     * release keeps its number. Milestones that name an old number are
     * updated to the new one. One audit entry for the whole change.
     *
     * @return array<int, ProjectTranche>
     */
    public function renumberTranches(Project $project, User $actor): array
    {
        return AuditLogger::transaction(function () use ($project, $actor) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            $ordered = ProjectTranche::sortByPlannedDate(
                ProjectTranche::query()->where('project_id', $locked->id)->get()
            );
            if ($ordered->isEmpty()) {
                throw ValidationException::withMessages(['tranche' => ['This project has no releases to renumber.']]);
            }
            if (! $this->canRenumberReleases($locked)) {
                throw ValidationException::withMessages(['tranche' => ['Only releases that are still scheduled and were never requested can be renumbered.']]);
            }

            $numbers = [];
            foreach ($ordered as $index => $tranche) {
                $old = (int) ($tranche->release_number ?? $tranche->sequence);
                if ($old > 0) {
                    $numbers[$old] = $index + 1;
                }
            }
            $before = $ordered->map(fn (ProjectTranche $t) => (int) ($t->release_number ?? $t->sequence))->implode(', ');
            $after = implode(', ', array_values($numbers));

            foreach ($ordered as $index => $tranche) {
                $name = ReleaseWording::renumber($tranche->name, $numbers);
                $tranche->update([
                    'release_number' => $index + 1,
                    'name' => $name ?? '',
                ]);
            }
            DB::table('projects')->where('id', $locked->id)->update(['last_release_number' => $ordered->count()]);

            AuditLogger::write(
                'renumbered',
                $locked,
                ['release_numbers' => $before],
                ['release_numbers' => $after],
                $actor,
                'Planned releases renumbered by planned date.'
            );

            return ProjectTranche::sortByPlannedDate(
                ProjectTranche::query()->where('project_id', $locked->id)->get()
            )->all();
        });
    }

    // ---------------------------------------------------------------- page state

    /**
     * What the project page needs to offer the right controls: current
     * values for the edit form, the budget against the line items, which
     * line items are in use, and which tranches can still change.
     */
    public function state(Project $project, ?User $viewer = null): array
    {
        $leader = $project->projectUsers()
            ->whereHas('role', fn ($q) => $q->where('slug', 'project-leader'))
            ->orderBy('id')->value('user_id');
        $usedIds = $project->libCategories()->get()->filter(fn (LibCategory $item) => $this->isUsed($item))->pluck('id')->values()->all();
        $pendingTranches = ApprovalRequest::query()
            ->where('project_id', $project->id)->where('type', 'disbursement')->where('status', 'pending')
            ->pluck('project_tranche_id')->filter()->map(fn ($id) => (int) $id)->all();
        $basis = $this->financials->funderTotalBasis($project);

        return [
            'funding_agency_id' => $project->funding_agency_id,
            'funder_reference' => $project->funder_reference,
            'start_date' => $project->start_date?->toDateString(),
            'end_date' => $project->end_date?->toDateString(),
            // Lifecycle status (Project::lifecycleStatus): a completed or
            // terminated project may get any leader (the one-active rule).
            'status_key' => $project->lifecycleStatus(),
            'project_leader_id' => $leader !== null ? (int) $leader : null,
            // From the Memorandum of Agreement (optional), with the period in words.
            'agreement' => $project->agreement(),
            // Printed on R&D Form B (optional; blank Monitoring Agency = the funder's name).
            'form_b' => $project->only(Project::formBPrintFields()),
            // Printed on purchase requests (optional; Requested by is always the Project Leader).
            'purchase_request' => $project->only(Project::purchaseRequestPrintFields()),
            'total_budget' => round((float) $project->total_approved_budget, 2),
            'allocated' => round((float) $project->libCategories()->sum('allocated_amount'), 2),
            // Funder and counterpart totals are the line-item sums.
            'funding_totals' => $this->financials->fundingTotals($project),
            'labels' => ProjectFinancialService::sourceLabels($project),
            // The standard Form B expense groups for the line item dialog (one list, App\Support\ExpenseGroups).
            'expense_groups' => ExpenseGroups::toArray(),
            'tranches_total' => round((float) $project->tranches()->sum('amount'), 2),
            // The funder's grant: the cap for planned releases and the base of their percent.
            'funder_total' => $basis['amount'],
            // moa | line_items | budget: where the funder total came from.
            'funder_total_source' => $basis['source'],
            // "Grant amount from the funder (per MOA)"; null when not entered.
            'funder_grant' => (float) $project->funding_agency_amount > 0 ? round((float) $project->funding_agency_amount, 2) : null,
            // After the first verified expense, amounts change only by realignment.
            'allocations_locked' => $this->hasVerifiedSpending($project),
            'used_line_items' => $usedIds,
            'editable_tranches' => $project->tranches()->where('status', '!=', 'released')->pluck('id')
                ->map(fn ($id) => (int) $id)->reject(fn ($id) => in_array($id, $pendingTranches, true))->values()->all(),
            // One-click renumbering is offered only while every release is
            // still scheduled and none was ever requested or released.
            'can_renumber_releases' => $this->canRenumberReleases($project),
            // LIB (Form B) approval: status, totals against the grant, and what the viewer may do.
            'lib' => $this->lib->state($project, $viewer),
        ];
    }

    // ---------------------------------------------------------------- options

    /** Funders and the active Project Leader accounts, for the forms. */
    public function options(): array
    {
        return [
            'funders' => \App\Models\FundingAgency::query()->orderBy('name')->get()
                ->map(fn ($agency) => ['id' => $agency->id, 'name' => $agency->name, 'acronym' => $agency->acronym])
                ->values()->all(),
            // `leads`: the active projects each one leads (one at most is allowed);
            // the form lists the free ones and greys the others with that project.
            'leaders' => (function () {
                $leads = ProjectLeaderRule::activeLeadershipsByUser();

                // Project Leader accounts, and anyone leading a project
                // through a project role (Assign to project), so an edited
                // project still lists its own leader.
                return User::query()
                    ->where('is_active', true)
                    ->where(fn ($query) => $query
                        ->whereHas('primaryRole', fn ($role) => $role->where('slug', 'project-leader'))
                        ->orWhereHas('projectUsers.role', fn ($role) => $role->where('slug', 'project-leader')))
                    ->orderBy('name')->get(['id', 'name'])
                    ->map(fn (User $user) => ['id' => $user->id, 'name' => $user->name, 'leads' => $leads[$user->id] ?? []])
                    ->values()->all();
            })(),
        ];
    }

    // ---------------------------------------------------------------- helpers

    private function leaderOrFail($userId): User
    {
        $user = User::with('primaryRole')->find($userId);
        // A Project Leader account, or a person who leads a project through
        // a project role (Assign to project: one account, a role per
        // project), the same people options() lists. ProjectLeaderRule
        // still allows one active project each.
        $leadsByProjectRole = $user && $user->projectIdsAs('project-leader') !== [];
        if (! $user || ! $user->is_active || ($user->primaryRole?->slug !== 'project-leader' && ! $leadsByProjectRole)) {
            throw ValidationException::withMessages(['project_leader_id' => ['Choose an active Project Leader account.']]);
        }

        return $user;
    }

    /**
     * Make $leader the project's only Project Leader: other people's leader
     * rows go (their other roles stay); the leader's own rows on the project
     * become one leader row (see User::rolesOn).
     */
    private function setLeader(Project $project, User $leader): void
    {
        $roleId = Role::where('slug', 'project-leader')->value('id');

        ProjectUser::query()
            ->where('project_id', $project->id)
            ->where('role_id', $roleId)
            ->where('user_id', '!=', $leader->id)
            ->get()
            ->each(fn (ProjectUser $row) => $row->delete());

        $own = ProjectUser::query()->where('project_id', $project->id)->where('user_id', $leader->id)->orderBy('id')->get();
        if ($own->isEmpty()) {
            ProjectUser::create(['project_id' => $project->id, 'user_id' => $leader->id, 'role_id' => $roleId, 'assigned_at' => now()]);

            return;
        }
        $own->slice(1)->each(fn (ProjectUser $row) => $row->delete());
        if ((int) $own->first()->role_id !== (int) $roleId) {
            $own->first()->update(['role_id' => $roleId]);
        }
    }

    /** `$pending`: the allocated total of new line items not saved yet (a Form B import). */
    private function requireWithinBudget(Project $project, float $amount, ?int $exceptId = null, string $key = 'allocated_amount', float $pending = 0.0): void
    {
        $budget = round((float) $project->total_approved_budget, 2);
        if ($budget <= 0) {
            throw ValidationException::withMessages([$key => ["Set the project's total budget first."]]);
        }
        $others = (float) $project->libCategories()->when($exceptId, fn ($q) => $q->whereKeyNot($exceptId))->sum('allocated_amount') + $pending;
        $total = round($others + $amount, 2);
        if ($total > $budget) {
            throw ValidationException::withMessages([$key => [
                'Line items would total ₱' . number_format($total, 2) . ', more than the total budget of ₱' . number_format($budget, 2)
                . '. ₱' . number_format(max(0, $budget - $others), 2) . ' is left to allocate.',
            ]]);
        }
    }

    /** Planned releases may not exceed the funder total (ProjectFinancialService::funderTotal). */
    private function requireTranchesWithinBudget(Project $project, float $amount, ?int $exceptId = null): void
    {
        $cap = $this->financials->funderTotal($project);
        $others = (float) $project->tranches()->when($exceptId, fn ($q) => $q->whereKeyNot($exceptId))->sum('amount');
        if ($cap > 0 && round($others + $amount, 2) > $cap) {
            throw ValidationException::withMessages(['amount' => [
                'Releases would total ₱' . number_format($others + $amount, 2) . ', more than the funder total of ₱' . number_format($cap, 2) . '.',
            ]]);
        }
    }

    /**
     * Shares of $total in whole centavos, in order; the last share takes the
     * remainder so the amounts add up to $total exactly.
     *
     * @param  array<int, float>  $percents
     * @return array<int, float>
     */
    public static function splitAmounts(float $total, array $percents): array
    {
        $cents = (int) round($total * 100);
        $amounts = [];
        $given = 0;
        foreach (array_values($percents) as $i => $percent) {
            $share = $i === count($percents) - 1 ? $cents - $given : (int) round($cents * $percent / 100);
            $given += $share;
            $amounts[] = round($share / 100, 2);
        }

        return $amounts;
    }

    /**
     * One name per place: category, cost type, group and sub-group.
     * `$pending`: new line items not saved yet (attribute arrays), checked too.
     */
    private function requireUniqueName(Project $project, array $fields, ?int $exceptId = null, array $pending = []): void
    {
        $lower = fn ($value) => mb_strtolower(trim((string) $value));
        $saved = $project->libCategories()
            ->where('category_type', $fields['category_type'])
            ->when($exceptId, fn ($q) => $q->whereKeyNot($exceptId))
            ->get()
            ->map(fn (LibCategory $item) => $item->only(['category_type', 'line_item_name', 'cost_type', 'expense_group', 'expense_subgroup']));
        $exists = $saved->concat($pending)
            ->contains(fn (array $item) => $item['category_type'] === $fields['category_type']
                && $lower($item['line_item_name']) === $lower($fields['line_item_name'])
                && ($item['cost_type'] ?: 'Direct') === $fields['cost_type']
                && $lower($item['expense_group'] ?: $item['line_item_name']) === $lower($fields['expense_group'])
                && $lower($item['expense_subgroup']) === $lower($fields['expense_subgroup']));
        if ($exists) {
            throw ValidationException::withMessages(['line_item_name' => ["This project already has a {$fields['category_type']} line item with that name in this group."]]);
        }
    }

    private function requireOpenTranche(ProjectTranche $tranche, string $verb): void
    {
        if ($tranche->isReleased()) {
            throw ValidationException::withMessages(['tranche' => ["The funds for this release are already released, so it cannot be {$verb}."]]);
        }
        $pending = ApprovalRequest::query()
            ->where('project_tranche_id', $tranche->id)->where('type', 'disbursement')->where('status', 'pending')
            ->exists();
        if ($pending) {
            throw ValidationException::withMessages(['tranche' => ["A fund release request for this release is pending, so it cannot be {$verb}."]]);
        }
    }

    /** Every release is still scheduled and has never been requested or released. */
    private function canRenumberReleases(Project $project): bool
    {
        $tranches = $project->tranches()->get(['id', 'release_number', 'status', 'released_at']);
        if ($tranches->isEmpty()) {
            return false;
        }
        if ($tranches->contains(fn (ProjectTranche $t) => $t->isReleased() || $t->released_at !== null)) {
            return false;
        }

        $ids = $tranches->pluck('id')->all();

        return ! ApprovalRequest::query()
            ->where('project_id', $project->id)
            ->whereIn('project_tranche_id', $ids)
            ->exists()
            && ! Liquidation::query()
                ->where('project_id', $project->id)
                ->whereIn('project_tranche_id', $ids)
                ->exists();
    }

    /** Any expense (any status, deleted drafts included), payroll row or purchase request. */
    private function isUsed(LibCategory $item): bool
    {
        return $item->expenses()->withTrashed()->exists()
            || $item->payrolls()->exists()
            || $item->purchaseRequests()->exists();
    }

    private function hasVerifiedSpending(Project $project): bool
    {
        return ProjectFinancialService::onlySpent($project->expenses())->exists()
            || ProjectFinancialService::onlySpentPayroll($project->payrolls())->exists();
    }

    private function projectSnapshot(Project $project): array
    {
        $leader = $project->projectUsers()
            ->whereHas('role', fn ($q) => $q->where('slug', 'project-leader'))
            ->with('user')->orderBy('id')->first();

        return [
            'title' => $project->title,
            'code' => $project->code,
            'funding_agency_id' => $project->funding_agency_id,
            'funder_reference' => $project->funder_reference,
            'total_approved_budget' => round((float) $project->total_approved_budget, 2),
            'start_date' => $project->start_date?->toDateString(),
            'end_date' => $project->end_date?->toDateString(),
            'project_leader_id' => $leader ? (int) $leader->user_id : null,
            'project_leader' => $leader?->user?->name,
            'moa_number' => $project->moa_number,
            'moa_date' => $project->moa_date?->toDateString(),
            'rd_committee_approved_date' => $project->rd_committee_approved_date?->toDateString(),
            'fund_source' => $project->fund_source,
            'funding_agency_amount' => round((float) $project->funding_agency_amount, 2),
        ] + $project->only(Project::formBPrintFields()) + $project->only(Project::purchaseRequestPrintFields());
    }

    private function lineItemSnapshot(LibCategory $item): array
    {
        return [
            'project_id' => $item->project_id,
            'category_type' => $item->category_type,
            'cost_type' => $item->cost_type,
            'expense_group' => $item->expense_group,
            'expense_subgroup' => $item->expense_subgroup,
            'line_item_name' => $item->line_item_name,
            'computation' => $item->computationText(),
            'implementing_agency_amount' => round((float) $item->implementing_agency_amount, 2),
            'funder_amount' => round((float) $item->funder_amount, 2),
            'allocated_amount' => round((float) $item->allocated_amount, 2),
        ];
    }

    private function trancheSnapshot(ProjectTranche $tranche): array
    {
        return [
            'project_id' => (int) $tranche->project_id,
            'sequence' => (int) $tranche->sequence,
            'release_number' => $tranche->release_number,
            'name' => $tranche->name,
            'amount' => round((float) $tranche->amount, 2),
            'planned_release_date' => $tranche->planned_release_date?->toDateString(),
        ];
    }
}

<?php

namespace App\Services;

use App\Models\ApprovalRequest;
use App\Models\Expense;
use App\Models\LibCategory;
use App\Models\Payroll;
use App\Models\Project;
use App\Models\ProjectPersonnel;
use App\Models\PurchaseRequest;
use App\Models\PurchaseRequestItem;
use App\Models\User;
use App\Rules\PlainText;
use App\Support\Csv;
use App\Support\ExpenseGroups;
use App\Support\LineItemComputation;
use App\Support\LineItemRules;
use App\Support\MoneyInput;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;

/**
 * Form B line items from a CSV file (Excel: Save As › CSV UTF-8). The
 * project's Project Leader previews the file (a dry run: nothing is saved
 * and the file is not stored), then imports the same file again: it is
 * read and checked again here, and the rows that can be saved are ADDED to
 * the draft, or REPLACE its line items, in one transaction with one audit
 * entry.
 *
 * Every row goes through the single "Add line item" rules
 * (App\Support\LineItemRules and ProjectSetupService), split in two:
 *  - error (hard, not imported): a required field left blank, a number
 *    that cannot be read or saved as typed (not a whole number, more than
 *    two decimals, negative, too large to store), an unknown class, cost
 *    type, group, sub-group or "Paid" word, text too long, a formula cell;
 *  - fix (soft, imported and shown red in the LIB until fixed): what can
 *    be saved but is still wrong, the live checks of LibIssueService: the
 *    same name as another line item in the group, no amount, quantity /
 *    rate / periods outside the dialog's limits.
 * The total budget and the MOA grant are LIB checks (submit), shown in the
 * preview's totals and never refuse a row. This class only turns the CSV
 * columns into the dialog's fields: the "Paid" words, "Other: <name>"
 * groups, peso text, and refuses formula cells.
 */
class FormBImportService
{
    public const MAX_BYTES = 1048576;
    public const MAX_ROWS = 300;
    public const TEMPLATE_NAME = 'lib-form-b-template.csv';

    public const MODE_ADD = 'add';
    public const MODE_REPLACE = 'replace';
    public const MODES = [self::MODE_ADD, self::MODE_REPLACE];

    /** Row status: saved as it is / saved and shown red / not imported. */
    public const STATUS_OK = 'ok';
    public const STATUS_FIX = 'fix';
    public const STATUS_ERROR = 'error';

    /** The largest whole number an unsigned INT column holds (quantity, periods). */
    private const STORABLE_COUNT = 4294967295;

    /** The largest amount a decimal(15,2) column holds. */
    private const STORABLE_AMOUNT = 9999999999999.99;

    /**
     * Validation failures that still leave a value that can be saved: a
     * whole number outside the dialog's limits (quantity 0 or 10,000,
     * periods 121) or a rate above ₱99,999,999.99. LibIssueService shows
     * them red after the import. Rule names as Validator::failed() gives them.
     */
    private const SOFT_RULES = [
        'quantity' => ['Min', 'Max'],
        'periods' => ['Min', 'Max'],
        'rate' => ['Max'],
    ];

    /** LibIssueService field => CSV column (for the preview's messages). */
    private const ISSUE_COLUMNS = [
        'line_item_name' => 'item',
        'quantity' => 'quantity',
        'rate' => 'rate',
        'rate_period' => 'paid',
        'periods' => 'periods',
    ];

    /** The template's columns, in order. */
    public const COLUMNS = ['category', 'cost_type', 'expense_group', 'sub_group', 'item', 'quantity', 'rate', 'paid', 'periods', 'msu_counterpart'];

    /** Columns the file must have (the others may be left out: their defaults apply). */
    public const REQUIRED_COLUMNS = ['category', 'expense_group', 'item', 'quantity', 'rate'];

    /** Columns that take a number; a signed number there is not a formula. */
    private const NUMERIC_COLUMNS = ['quantity', 'rate', 'periods', 'msu_counterpart'];

    /** Request field => CSV column, for the messages of each row. */
    private const FIELD_COLUMNS = [
        'category_type' => 'category',
        'cost_type' => 'cost_type',
        'expense_group' => 'expense_group',
        'expense_subgroup' => 'sub_group',
        'line_item_name' => 'item',
        'quantity' => 'quantity',
        'rate' => 'rate',
        'rate_period' => 'paid',
        'periods' => 'periods',
        'implementing_agency_amount' => 'msu_counterpart',
        // The total budget check.
        'funder_amount' => 'budget',
        'allocated_amount' => 'budget',
    ];

    /** "Paid" words => rate_period (One time is none). */
    private const PAID = [
        'one time' => null, 'one-time' => null, 'onetime' => null, 'once' => null,
        'monthly' => 'month', 'month' => 'month',
        'quarterly' => 'quarter', 'quarter' => 'quarter',
    ];

    private const PAID_LABELS = ['' => 'One time', 'month' => 'Monthly', 'quarter' => 'Quarterly'];

    /** Clearer words for a file than the dialog's ("Choose …"). */
    private const MESSAGES = [
        'category_type.required' => 'Write PS or MOOE.',
        'category_type.in' => 'Write PS or MOOE.',
        'cost_type.in' => 'Write Direct or Indirect (blank = Direct).',
        'rate_period.in' => 'Write One time, Monthly or Quarterly.',
        'expense_group.required' => 'Write the expense group.',
        'rate.numeric' => 'Write the rate as a number, e.g. 8,800.00.',
        'implementing_agency_amount.numeric' => 'Write the counterpart as a number, e.g. 1,500.00, or leave it blank.',
    ];

    public const FORMULA_MESSAGE = 'Starts with = + - or @, which spreadsheets run as a formula. Remove that first character.';

    public function __construct(
        private ProjectSetupService $setup,
        private LibApprovalService $lib,
        private ProjectFinancialService $financials,
        private LibIssueService $issues,
    ) {
    }

    /** The template: the column names and two example rows. */
    public static function templateRows(): array
    {
        return [
            self::COLUMNS,
            ['PS', 'Direct', 'Honoraria', '', 'Project Leader', 1, '8,800.00', 'Monthly', 12, ''],
            ['MOOE', 'Direct', 'Supplies and Materials Expenses', 'Office Supplies Expenses', 'Bond paper', 10, '250.00', 'One time', '', ''],
        ];
    }

    /** The same policy as adding a line item: the project's Project Leader (403), while Draft or Returned (422). */
    public function authorize(Project $project, User $actor): void
    {
        $this->lib->requireEditor($project, $actor);
        $this->lib->requireEditable($project);
    }

    /**
     * The dry run: every row with its status (ok / fix / error), messages,
     * normalized values and server-computed amounts, the totals of the draft
     * after the import against the MOA grant and the total budget, and
     * whether "Replace the current draft" is possible. Saves nothing.
     */
    public function preview(Project $project, UploadedFile $file, User $actor, string $mode = self::MODE_ADD): array
    {
        $this->authorize($project, $actor);
        $records = $this->read($file);
        $blocker = $this->replaceBlocker($project);
        $replace = $mode === self::MODE_REPLACE && $blocker === null;
        [$result] = $this->check($project, $records, $replace);

        return ['file' => ['name' => self::fileName($file), 'rows' => count($records)]] + $result + [
            'mode' => $replace ? self::MODE_REPLACE : self::MODE_ADD,
            'replace' => [
                'allowed' => $blocker === null,
                'reason' => $blocker,
                'existing' => (int) $project->libCategories()->count(),
            ],
        ];
    }

    /**
     * Read and check the file again (never rows sent back by the browser),
     * then save every row that can be saved (ok and fix) in one transaction
     * with one audit entry. Replace first removes the draft's line items;
     * it is refused (422 on `mode`) once any of them is in use.
     *
     * @return array{imported: int, need_fixing: int, skipped: int, replaced: int, mode: string}
     */
    public function import(Project $project, UploadedFile $file, User $actor, string $mode = self::MODE_ADD): array
    {
        $this->lib->requireEditor($project, $actor);
        $records = $this->read($file);
        $name = self::fileName($file);

        return AuditLogger::transaction(function () use ($project, $records, $name, $actor, $mode) {
            $locked = Project::whereKey($project->id)->lockForUpdate()->firstOrFail();
            $this->lib->requireEditable($locked);
            $replace = $mode === self::MODE_REPLACE;
            if ($replace && ($blocker = $this->replaceBlocker($locked))) {
                throw ValidationException::withMessages(['mode' => [$blocker]]);
            }
            [$result, $ready] = $this->check($locked, $records, $replace);
            if ($ready === []) {
                throw ValidationException::withMessages(['file' => ['No rows can be imported. Fix the rows that cannot be imported, then choose the file again.']]);
            }

            $removed = [];
            if ($replace) {
                $old = $locked->libCategories()->orderBy('id')->lockForUpdate()->get();
                $removed = $old->map(fn (LibCategory $item) => [
                    'id' => $item->id,
                    'category_type' => $item->category_type,
                    'expense_group' => $item->expense_group,
                    'line_item_name' => $item->line_item_name,
                    'allocated_amount' => round((float) $item->allocated_amount, 2),
                ])->all();
                LibCategory::query()->whereIn('id', $old->pluck('id'))->delete();
            }
            foreach ($ready as $attributes) {
                LibCategory::create($attributes);
            }

            $count = count($ready);
            $fix = $result['counts']['fix'];
            $rows = $count === 1 ? 'row' : 'rows';
            $reason = $replace
                ? "Form B imported (replace): {$count} {$rows} from {$name} replaced " . count($removed) . ' line ' . (count($removed) === 1 ? 'item' : 'items')
                : "Form B imported (add): {$count} {$rows} from {$name}";
            AuditLogger::write('imported', $locked, $replace ? ['line_items' => $removed] : [], [
                'file' => $name,
                'mode' => $replace ? self::MODE_REPLACE : self::MODE_ADD,
                'rows_imported' => $count,
                'rows_need_fixing' => $fix,
                'rows_skipped' => $result['counts']['errors'],
                'line_items_replaced' => count($removed),
                'funder_amount' => $result['totals']['ready']['funder'],
                'implementing_agency_amount' => $result['totals']['ready']['counterpart'],
                'allocated_amount' => $result['totals']['ready']['allocated'],
            ], $actor, $reason . ($fix > 0 ? " ({$fix} need fixing)" : ''));

            return [
                'imported' => $count,
                'need_fixing' => $fix,
                'skipped' => $result['counts']['errors'],
                'replaced' => count($removed),
                'mode' => $replace ? self::MODE_REPLACE : self::MODE_ADD,
            ];
        });
    }

    /**
     * Why "Replace the current draft" is not possible, or null when it is:
     * the LIB is not Draft / Returned, or something already points at the
     * draft's line items (expenses, payroll, purchase requests, personnel)
     * or at the project's money (a fund release or other request, a
     * released tranche). Removing the line items would orphan or delete it.
     */
    public function replaceBlocker(Project $project): ?string
    {
        if (! $project->libEditable()) {
            return 'The LIB is approved or waiting for approval, so its line items cannot be replaced.';
        }
        $ids = $project->libCategories()->pluck('id');
        if ($ids->isNotEmpty() && (
            Expense::withTrashed()->whereIn('lib_category_id', $ids)->exists()
            || Payroll::query()->whereIn('lib_category_id', $ids)->exists()
            || PurchaseRequest::query()->whereIn('lib_category_id', $ids)->exists()
            || PurchaseRequestItem::query()->whereIn('lib_category_id', $ids)->exists()
        )) {
            return 'Some line items already have expenses, payroll or purchase requests, so the draft cannot be replaced. Add to it instead.';
        }
        if ($ids->isNotEmpty() && ProjectPersonnel::query()->whereIn('lib_category_id', $ids)->exists()) {
            return 'Personnel are linked to some line items, so the draft cannot be replaced. Add to it instead.';
        }
        $requests = ApprovalRequest::query()->where('project_id', $project->id)->where('type', '!=', LibApprovalService::TYPE)->exists();
        if ($requests || $project->tranches()->get()->contains(fn ($tranche) => $tranche->isReleased())) {
            return 'This project already has fund releases or requests, so the draft cannot be replaced. Add to it instead.';
        }

        return null;
    }

    // ---------------------------------------------------------------- reading

    /**
     * The data rows of the file: [spreadsheet row number, column => cell].
     * Refuses (422 on `file`) anything but a UTF-8 CSV text file of at most
     * 1 MB and 300 rows with the required columns. A UTF-8 BOM is dropped;
     * empty rows are skipped.
     *
     * @return array<int, array{0: int, 1: array<string, string>}>
     */
    private function read(UploadedFile $file): array
    {
        $fail = fn (string $message) => throw ValidationException::withMessages(['file' => [$message]]);

        if (! $file->isValid()) {
            $fail('The file could not be uploaded. Please try again.');
        }
        if (strtolower((string) $file->getClientOriginalExtension()) !== 'csv') {
            $fail('Choose a .csv file. In Excel: File › Save As › "CSV UTF-8 (Comma delimited)".');
        }
        if ((int) $file->getSize() > self::MAX_BYTES) {
            $fail('The file is larger than 1 MB. Split it into smaller files.');
        }
        $content = (string) file_get_contents($file->getRealPath());
        if (str_starts_with($content, "\xEF\xBB\xBF")) {
            $content = substr($content, 3);
        }
        if (trim($content) === '') {
            $fail('The file is empty.');
        }
        if (str_starts_with($content, "\xFF\xFE") || str_starts_with($content, "\xFE\xFF")) {
            $fail('The file is saved as UTF-16 (Unicode text). In Excel, save it as "CSV UTF-8 (Comma delimited)".');
        }
        if (str_contains($content, "\0") || ! $this->isTextType((string) $file->getMimeType())) {
            $fail('This is not a CSV text file. In Excel: File › Save As › "CSV UTF-8 (Comma delimited)".');
        }
        if (! mb_check_encoding($content, 'UTF-8')) {
            $fail('The file is not UTF-8 text. In Excel, save it as "CSV UTF-8 (Comma delimited)".');
        }

        $handle = fopen('php://temp', 'r+');
        fwrite($handle, $content);
        rewind($handle);
        $records = [];
        while (($cells = fgetcsv($handle, 0, ',', '"', '')) !== false) {
            $records[] = array_map(fn ($cell) => (string) $cell, $cells);
        }
        fclose($handle);

        $columns = $this->columns(array_shift($records) ?? [], $fail);
        $rows = [];
        foreach ($records as $index => $cells) {
            if (implode('', array_map('trim', $cells)) === '') {
                continue;
            }
            $row = [];
            foreach ($columns as $position => $column) {
                $row[$column] = $cells[$position] ?? '';
            }
            // Row 1 holds the column names, so the first data row is row 2 (as in Excel).
            $rows[] = [$index + 2, $row];
        }
        if ($rows === []) {
            $fail('The file has no line items under the column names.');
        }
        if (count($rows) > self::MAX_ROWS) {
            $fail('The file has ' . count($rows) . ' rows. Import at most ' . self::MAX_ROWS . ' rows at a time.');
        }

        return $rows;
    }

    /** Text types as identified from the content (a .csv that is really a workbook, PDF or image is refused). */
    private function isTextType(string $mime): bool
    {
        return str_starts_with($mime, 'text/') || in_array($mime, ['application/csv', 'application/vnd.ms-excel'], true);
    }

    /**
     * position => column from the first row: names in any case and order
     * ("Cost type", "sub-group" work); unknown columns are ignored.
     *
     * @return array<int, string>
     */
    private function columns(array $header, callable $fail): array
    {
        $columns = [];
        foreach ($header as $position => $name) {
            $key = strtolower(trim(preg_replace('/[\s\-]+/u', '_', trim((string) $name)), '_'));
            $key = $key === 'subgroup' ? 'sub_group' : $key;
            if (! in_array($key, self::COLUMNS, true)) {
                continue;
            }
            if (in_array($key, $columns, true)) {
                $fail("The column \"{$key}\" appears twice in the first row.");
            }
            $columns[$position] = $key;
        }
        $missing = array_values(array_diff(self::REQUIRED_COLUMNS, $columns));
        if ($missing !== []) {
            $fail((count($missing) === 1 ? "The file has no \"{$missing[0]}\" column" : 'The file has no "' . implode('", "', $missing) . '" columns')
                . '. The first row must hold the column names: ' . implode(', ', self::COLUMNS) . '. Download the template to start from it.');
        }

        return $columns;
    }

    // ---------------------------------------------------------------- checking

    /**
     * Each row through the single add's rules, split into what cannot be
     * saved (error) and what is saved but still needs fixing (fix: the live
     * checks of LibIssueService). Duplicate names are marked as the LIB will
     * mark them after the import: EVERY row that shares a name with another
     * imported row, and every row with the name of a line item already in the
     * draft (Add; that draft item turns red too, counted in `draft_fix`).
     * With $replace the draft's line items are left out, as they will be
     * removed. Returns the public result and the attributes of the rows to
     * save (ok and fix).
     *
     * @return array{0: array, 1: array<int, array>}
     */
    private function check(Project $project, array $records, bool $replace = false): array
    {
        $project->loadMissing('fundingAgency');
        $agency = ProjectFinancialService::sourceLabels($project)['implementing_agency'];
        // Duplicate key => how many draft line items have it.
        $saved = [];
        if (! $replace) {
            foreach ($project->libCategories()->get() as $item) {
                $key = LibIssueService::duplicateKey($item->only(['category_type', 'cost_type', 'expense_group', 'expense_subgroup', 'line_item_name']));
                $saved[$key] = ($saved[$key] ?? 0) + 1;
            }
        }

        // First pass: what each row is on its own (error, or its attributes and row issues).
        $checked = [];
        $inFile = [];
        foreach ($records as [$number, $cells]) {
            [$data, $errors, $suggestions] = $this->fields($cells);

            $validator = Validator::make($data, LineItemRules::rules(true), array_merge(LineItemRules::messages(), self::MESSAGES));
            $invalid = $validator->errors()->messages(); // runs the rules; failed() is empty before
            $failed = $validator->failed();
            foreach ($invalid as $field => $messages) {
                if (! $this->isSoft($field, $data[$field] ?? null, array_keys($failed[$field] ?? []))) {
                    $errors[self::FIELD_COLUMNS[$field] ?? $field] ??= $messages[0];
                }
            }

            $attributes = null;
            $issues = [];
            if ($errors === []) {
                $attributes = $this->setup->importedLineItem($project, $data);
                if (max($attributes['funder_amount'], $attributes['implementing_agency_amount'], $attributes['funder_amount'] + $attributes['implementing_agency_amount']) > self::STORABLE_AMOUNT) {
                    $errors['rate'] = 'The amount is too large to save. Check the quantity, rate and periods.';
                    $attributes = null;
                }
            }
            $key = null;
            if ($attributes !== null) {
                $issues = LibIssueService::rowIssues($attributes, $agency);
                $key = LibIssueService::duplicateKey($attributes);
                $inFile[$key] = ($inFile[$key] ?? 0) + 1;
            }
            $checked[] = [$number, $data, $attributes, $errors, $suggestions, $issues, $key];
        }

        // Second pass: duplicate names, now that every imported row is known.
        $rows = [];
        $ready = [];
        $fix = 0;
        $duplicateSaved = 0;
        $draftKeys = [];
        foreach ($checked as [$number, $data, $attributes, $errors, $suggestions, $issues, $key]) {
            if ($attributes !== null) {
                if (isset($saved[$key])) {
                    array_unshift($issues, LibIssueService::duplicateIssue($attributes['category_type'], true));
                    $duplicateSaved++;
                    $draftKeys[$key] = true;
                } elseif ($inFile[$key] > 1) {
                    array_unshift($issues, LibIssueService::duplicateIssue($attributes['category_type']));
                }
                $ready[] = $attributes;
                $fix += $issues !== [] ? 1 : 0;
            }
            $rows[] = $this->rowResult($number, $data, $attributes, $errors, $suggestions, $issues);
        }
        $draftFix = array_sum(array_intersect_key($saved, $draftKeys));

        return [['rows' => $rows, 'counts' => [
            'rows' => count($rows),
            // Imported (ok and fix), of which `fix` are shown red in the LIB.
            'ready' => count($ready),
            'fix' => $fix,
            // Not imported.
            'errors' => count($rows) - count($ready),
            // Rows with the name of a line item already in the draft (Add).
            'duplicates_saved' => $duplicateSaved,
            // Draft line items that turn red after the import (they share a name with a row).
            'draft_fix' => $draftFix,
        ], 'totals' => $this->totals($project, $ready, $replace)], $ready];
    }

    /**
     * A validation failure that still leaves a value that can be saved
     * (SOFT_RULES): a whole number from 0 up to what the column holds, or
     * a readable rate. Every other failure is hard.
     */
    private function isSoft(string $field, $value, array $rules): bool
    {
        $soft = self::SOFT_RULES[$field] ?? [];
        if ($rules === [] || array_diff($rules, $soft) !== []) {
            return false;
        }
        if ($field === 'rate') {
            return is_numeric($value) && (float) $value <= self::STORABLE_AMOUNT;
        }

        return filter_var($value, FILTER_VALIDATE_INT) !== false && (int) $value >= 0 && (int) $value <= self::STORABLE_COUNT;
    }

    /**
     * The dialog's request fields from one row's cells, plus the messages
     * of this file format (formula cells, unknown groups) and the "did you
     * mean" names.
     *
     * @return array{0: array, 1: array<string, string>, 2: array<string, string>}
     */
    private function fields(array $cells): array
    {
        $errors = [];
        foreach ($cells as $column => $cell) {
            if ($this->isFormula($cell, in_array($column, self::NUMERIC_COLUMNS, true))) {
                $errors[$column] = self::FORMULA_MESSAGE;
            }
        }
        $cell = fn (string $column) => trim($cells[$column] ?? '');
        $blankToNull = fn (string $value) => $value === '' ? null : $value;

        $category = strtoupper($cell('category'));
        $category = array_key_exists($category, ExpenseGroups::GROUPS) ? $category : $cell('category');

        $costType = $cell('cost_type');
        foreach (LibCategory::COST_TYPES as $type) {
            if (in_array(mb_strtolower($costType), [mb_strtolower($type), mb_strtolower($type) . ' cost'], true)) {
                $costType = $type;
            }
        }

        $suggestions = [];
        [$group, $groupError, $groupSuggestion] = $this->group($category, $cell('expense_group'));
        [$subgroup, $subgroupError, $subgroupSuggestion] = $this->subgroup($group, $cell('sub_group'));
        foreach (['expense_group' => [$groupError, $groupSuggestion], 'sub_group' => [$subgroupError, $subgroupSuggestion]] as $column => [$message, $suggestion]) {
            if ($message !== null) {
                $errors[$column] ??= $message;
            }
            if ($suggestion !== null) {
                $suggestions[$column] = $suggestion;
            }
        }

        $paid = mb_strtolower(preg_replace('/\s+/u', ' ', $cell('paid')));
        $ratePeriod = $paid === '' ? null : (array_key_exists($paid, self::PAID) ? self::PAID[$paid] : $cell('paid'));

        // "1,000" (a formatted Excel cell) is 1000; amounts also take a ₱ (MoneyInput).
        $whole = fn (string $value) => preg_match('/^\d{1,3}(,\d{3})+$/', $value) ? str_replace(',', '', $value) : $value;

        $data = [
            'category_type' => $category,
            'cost_type' => $blankToNull($costType),
            'expense_group' => $group,
            'expense_subgroup' => $blankToNull($subgroup),
            'line_item_name' => $cell('item'),
            'quantity' => $whole($cell('quantity')),
            'rate' => MoneyInput::normalize($cell('rate')),
            'rate_period' => $ratePeriod,
            'periods' => $blankToNull($whole($cell('periods'))),
            'implementing_agency_amount' => $blankToNull((string) MoneyInput::normalize($cell('msu_counterpart'))),
        ];

        return [$data, $errors, $suggestions];
    }

    /**
     * Spreadsheet formula injection (App\Support\Csv): a cell that starts
     * with = + - @ (or a tab / CR) is refused. In a number column a signed
     * number ("-500", "+1,500.00") is not a formula: the row rules decide it.
     */
    private function isFormula(string $cell, bool $numeric): bool
    {
        if ($numeric && preg_match('/^\s*[+-]?\s*(₱\s*)?\d[\d,]*(\.\d+)?\s*$/u', $cell)) {
            return false;
        }

        return Csv::startsLikeFormula($cell);
    }

    /**
     * A standard group of the category (any case), or "Other: <name>" (the
     * dialog's Other…). Any other name is refused with the closest standard
     * group as "did you mean".
     *
     * @return array{0: string, 1: ?string, 2: ?string} [group, message, suggestion]
     */
    private function group(string $category, string $text): array
    {
        if (preg_match('/^other\s*:\s*(.*)$/isu', $text, $match)) {
            return [trim($match[1]), null, null];
        }
        if ($text === '' || ! array_key_exists($category, ExpenseGroups::GROUPS)) {
            return [$text, null, null]; // validation names the blank group or the category
        }
        $group = ExpenseGroups::canonicalGroup($category, $text);
        if (ExpenseGroups::isStandardGroup($category, $group)) {
            return [$group, null, null];
        }
        $suggestion = self::closest($text, ExpenseGroups::GROUPS[$category]);

        return [$text, "\"{$text}\" is not a standard {$category} expense group. Did you mean \"{$suggestion}\"? For a group of your own, write \"Other: {$text}\".", $suggestion];
    }

    /**
     * Blank (none), a standard sub-group of the group (any case), or
     * "Other: <name>".
     *
     * @return array{0: string, 1: ?string, 2: ?string} [sub-group, message, suggestion]
     */
    private function subgroup(string $group, string $text): array
    {
        if ($text === '') {
            return ['', null, null];
        }
        if (preg_match('/^other\s*:\s*(.*)$/isu', $text, $match)) {
            return [trim($match[1]), null, null];
        }
        $standard = ExpenseGroups::SUBGROUPS[$group] ?? [];
        $subgroup = ExpenseGroups::canonicalSubgroup($group, $text);
        if (in_array($subgroup, $standard, true)) {
            return [$subgroup, null, null];
        }
        if ($standard === []) {
            return [$text, "\"{$group}\" has no standard sub-groups. Leave it blank, or write \"Other: {$text}\".", null];
        }
        $suggestion = self::closest($text, $standard);

        return [$text, "\"{$text}\" is not a standard sub-group of {$group}. Did you mean \"{$suggestion}\"? For a sub-group of your own, write \"Other: {$text}\".", $suggestion];
    }

    /** The name in $names closest to $text (edit distance, ignoring case). */
    public static function closest(string $text, array $names): string
    {
        $needle = mb_substr(mb_strtolower($text), 0, 200);
        $best = $names[0];
        $bestDistance = PHP_INT_MAX;
        foreach ($names as $name) {
            $distance = levenshtein($needle, mb_strtolower($name));
            if ($distance < $bestDistance) {
                [$best, $bestDistance] = [$name, $distance];
            }
        }

        return $best;
    }

    /**
     * One row of the preview: values as they will be saved when imported,
     * else as read. `errors` are why an error row is not imported, or the
     * issues of a fix row ({column, message, code}: the message as the LIB
     * shows it after the import).
     */
    private function rowResult(int $number, array $data, ?array $saved, array $errors, array $suggestions, array $issues = []): array
    {
        $source = $saved ?? $data;
        $period = $source['rate_period'] ?? null;
        $status = $saved === null ? self::STATUS_ERROR : ($issues !== [] ? self::STATUS_FIX : self::STATUS_OK);

        return [
            'row' => $number,
            'status' => $status,
            'errors' => $saved === null
                ? array_map(fn ($column, $message) => ['column' => $column, 'message' => $message], array_keys($errors), $errors)
                : array_map(fn (array $issue) => [
                    'column' => self::ISSUE_COLUMNS[$issue['field']] ?? $issue['field'],
                    'message' => $issue['message'],
                    'code' => $issue['code'],
                ], $issues),
            'suggestions' => (object) $suggestions,
            'values' => [
                'category' => $source['category_type'],
                'cost_type' => $saved ? $saved['cost_type'] : ($data['cost_type'] ?? 'Direct'),
                'expense_group' => $source['expense_group'],
                'sub_group' => $source['expense_subgroup'],
                'item' => $source['line_item_name'],
                'quantity' => $source['quantity'],
                'rate' => $source['rate'],
                'paid' => self::PAID_LABELS[$period ?? ''] ?? (string) $period,
                'periods' => $source['periods'],
                'msu_counterpart' => $saved ? $saved['implementing_agency_amount'] : $data['implementing_agency_amount'],
            ],
            // Computed by the server, exactly as a single add saves it.
            'funder_amount' => $saved ? $saved['funder_amount'] : null,
            'implementing_agency_amount' => $saved ? $saved['implementing_agency_amount'] : null,
            'allocated' => $saved ? round($saved['funder_amount'] + $saved['implementing_agency_amount'], 2) : null,
            'computation' => $saved ? LineItemComputation::describe($saved) : null,
        ];
    }

    /**
     * The current line items, the rows to import and both together, against
     * the MOA grant and the total budget. With $replace the current line
     * items count as none (they will be removed).
     */
    private function totals(Project $project, array $ready, bool $replace = false): array
    {
        $current = $this->financials->fundingTotals($project);
        $existing = $replace
            ? ['funder' => 0.0, 'counterpart' => 0.0, 'allocated' => 0.0, 'count' => 0]
            : ['funder' => $current['funder'], 'counterpart' => $current['implementing_agency'], 'allocated' => $current['total'], 'count' => $project->libCategories()->count()];
        $funder = round(array_sum(array_column($ready, 'funder_amount')), 2);
        $counterpart = round(array_sum(array_column($ready, 'implementing_agency_amount')), 2);
        $new = ['funder' => $funder, 'counterpart' => $counterpart, 'allocated' => round($funder + $counterpart, 2), 'count' => count($ready)];
        $after = [];
        foreach ($existing as $key => $value) {
            $after[$key] = $key === 'count' ? $value + $new[$key] : round($value + $new[$key], 2);
        }
        $grant = round((float) $project->funding_agency_amount, 2);
        $budget = round((float) $project->total_approved_budget, 2);

        return [
            'existing' => $existing,
            'ready' => $new,
            'after' => $after,
            // The MOA grant (null when not entered) and the total budget.
            'grant' => $grant > 0 ? $grant : null,
            'grant_difference' => $grant > 0 ? round($after['funder'] - $grant, 2) : null,
            'total_budget' => $budget,
            'budget_difference' => round($after['allocated'] - $budget, 2),
        ];
    }

    /** The file's name as typed, one plain line (for the screen and the audit entry). */
    private static function fileName(UploadedFile $file): string
    {
        $name = preg_replace(PlainText::PATTERN, '', basename((string) $file->getClientOriginalName()));

        return mb_substr(trim($name) !== '' ? trim($name) : 'file.csv', 0, 150);
    }
}

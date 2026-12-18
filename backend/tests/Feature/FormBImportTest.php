<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\LibCategory;
use App\Models\Project;
use App\Services\AuditLogger;
use App\Services\FormBImportService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * Form B line items from a CSV file: the template, the preview (dry run)
 * and the import. Each row follows exactly the single "Add line item"
 * rules; only the project's Project Leader, while Draft or Returned.
 */
class FormBImportTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    private const HEADER = 'category,cost_type,expense_group,sub_group,item,quantity,rate,paid,periods,msu_counterpart';

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        // Budget 1,000,000; the fixture line item (Supplies) has 500,000.
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_DRAFT]));
        $this->actingAs($this->projectLeader);
    }

    private function url(?Project $project = null): string
    {
        return '/api/projects/' . ($project ?? $this->project)->id . '/line-items/import';
    }

    private function csv(array $rows, string $header = self::HEADER, string $name = 'form-b.csv'): UploadedFile
    {
        return UploadedFile::fake()->createWithContent($name, implode("\r\n", array_merge([$header], $rows)) . "\r\n");
    }

    private function preview(UploadedFile $file)
    {
        return $this->post($this->url(), ['file' => $file], ['Accept' => 'application/json']);
    }

    private function import(UploadedFile $file, array $extra = [])
    {
        return $this->post($this->url(), ['file' => $file, 'confirm' => '1'] + $extra, ['Accept' => 'application/json']);
    }

    private function itemCount(): int
    {
        return LibCategory::where('project_id', $this->project->id)->count();
    }

    // ---------------------------------------------------------------- template

    public function test_the_template_has_the_columns_and_two_example_rows_that_import_cleanly(): void
    {
        $response = $this->get("/api/projects/{$this->project->id}/line-items/import-template")->assertOk();
        $this->assertStringContainsString('lib-form-b-template.csv', $response->headers->get('Content-Disposition'));
        $lines = explode("\r\n", ltrim($response->getContent(), "\xEF\xBB\xBF"));
        $this->assertSame(self::HEADER, $lines[0]);
        $this->assertCount(3, $lines);

        $preview = $this->preview(UploadedFile::fake()->createWithContent('lib-form-b-template.csv', $response->getContent()))->assertOk();
        $preview->assertJsonPath('counts.ready', 2)->assertJsonPath('counts.errors', 0)
            ->assertJsonPath('rows.0.funder_amount', 105600)  // 1 x 8,800/mo x 12
            ->assertJsonPath('rows.1.funder_amount', 2500)    // 10 x 250 one time
            ->assertJsonPath('rows.1.values.sub_group', 'Office Supplies Expenses');
    }

    // ---------------------------------------------------------------- permission

    public function test_only_the_project_leader_while_draft_or_returned(): void
    {
        $file = fn () => $this->csv(['PS,Direct,Honoraria,,Project Leader,1,8800,Monthly,12,']);

        foreach ([$this->researcher, $this->assistant, $this->finance, $this->programLeader] as $user) {
            $this->actingAs($user);
            $this->preview($file())->assertForbidden();
            $this->import($file())->assertForbidden();
        }

        // The Project Leader of another project.
        $other = $this->freeLeader();
        AuditLogger::muted(fn () => $this->assignTo($other, $this->otherProject, 'project-leader'));
        $this->actingAs($other);
        $this->preview($file())->assertForbidden();
        $this->import($file())->assertForbidden();

        $this->actingAs($this->projectLeader);
        foreach ([Project::LIB_SUBMITTED, Project::LIB_APPROVED] as $status) {
            AuditLogger::muted(fn () => $this->project->update(['lib_status' => $status]));
            $this->preview($file())->assertStatus(422)->assertJsonValidationErrors(['lib']);
            $this->import($file())->assertStatus(422)->assertJsonValidationErrors(['lib']);
        }
        $this->assertSame(1, $this->itemCount());

        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_RETURNED]));
        $this->preview($file())->assertOk()->assertJsonPath('counts.ready', 1);
        $this->import($file())->assertCreated()->assertJsonPath('imported', 1);
    }

    // ---------------------------------------------------------------- limits

    public function test_file_type_size_rows_and_encoding_limits(): void
    {
        $row = 'MOOE,Direct,Utilities,,Electricity,1,100,One time,,';
        $error = fn ($response) => $response->assertStatus(422)->assertJsonValidationErrors(['file'])->json('errors.file.0');

        // Not .csv by name.
        $this->assertStringContainsString('.csv', $error($this->preview($this->csv([$row], self::HEADER, 'form-b.txt'))));
        // .csv by name but a workbook (zip) inside.
        $this->assertStringContainsString('not a CSV text file', $error($this->preview(UploadedFile::fake()->createWithContent('form-b.csv', "PK\x03\x04\x14\x00\x06\x00\x08\x00\x00\x00!\x00binary"))));
        // Over 1 MB.
        $big = UploadedFile::fake()->createWithContent('big.csv', self::HEADER . "\r\n" . str_repeat($row . "\r\n", 30000));
        $this->assertGreaterThan(FormBImportService::MAX_BYTES, $big->getSize());
        $this->assertStringContainsString('1 MB', $error($this->preview($big)));
        // Over 300 rows (blank rows are not counted).
        $rows = array_map(fn ($i) => "MOOE,Direct,Utilities,,Item {$i},1,1,One time,,", range(1, 301));
        $this->assertStringContainsString('301 rows', $error($this->preview($this->csv($rows))));
        $this->preview($this->csv(array_merge(array_slice($rows, 0, 300), [',,,,,,,,,', '']))) ->assertOk()->assertJsonPath('counts.rows', 300);
        // Not UTF-8: Windows-1252 (Excel's plain "CSV") and UTF-16.
        $this->assertStringContainsString('UTF-8', $error($this->preview(UploadedFile::fake()->createWithContent('f.csv', self::HEADER . "\r\nMOOE,Direct,Utilities,,Caf\xE9,1,100,One time,,"))));
        $utf16 = "\xFF\xFE" . mb_convert_encoding(self::HEADER . "\r\n" . $row, 'UTF-16LE', 'UTF-8');
        $this->assertStringContainsString('UTF-16', $error($this->preview(UploadedFile::fake()->createWithContent('f.csv', $utf16))));
        // Empty, and only the header.
        $this->assertStringContainsString('empty', $error($this->preview(UploadedFile::fake()->createWithContent('f.csv', "\xEF\xBB\xBF"))));
        $this->assertStringContainsString('no line items', $error($this->preview($this->csv([]))));

        // A UTF-8 BOM (Excel's "CSV UTF-8") is dropped: the first column is still found.
        $this->preview(UploadedFile::fake()->createWithContent('f.csv', "\xEF\xBB\xBF" . self::HEADER . "\r\nMOOE,Direct,Utilities,,Café ₱,1,100,One time,,"))
            ->assertOk()->assertJsonPath('counts.ready', 1)->assertJsonPath('rows.0.values.item', 'Café ₱');
        $this->assertSame(1, $this->itemCount());
    }

    public function test_column_names_in_any_case_and_order_and_a_missing_column_is_named(): void
    {
        $this->preview($this->csv(['8800,12,Project Leader,monthly,ps,HONORARIA,1'], 'Rate, Periods ,ITEM,Paid,Category,Expense Group,quantity'))
            ->assertOk()
            ->assertJsonPath('counts.ready', 1)
            ->assertJsonPath('rows.0.values.category', 'PS')
            ->assertJsonPath('rows.0.values.expense_group', 'Honoraria')
            ->assertJsonPath('rows.0.values.cost_type', 'Direct')
            ->assertJsonPath('rows.0.values.paid', 'Monthly')
            ->assertJsonPath('rows.0.funder_amount', 105600);

        $message = $this->preview($this->csv(['PS,Honoraria,Project Leader,1'], 'category,expense_group,item,quantity'))
            ->assertStatus(422)->json('errors.file.0');
        $this->assertStringContainsString('no "rate" column', $message);
    }

    // ---------------------------------------------------------------- row rules

    /**
     * Every case through the preview and through the single add. What the
     * single add accepts is ready with the same funder share. What it
     * refuses is either not imported (error: blank, unreadable, unknown,
     * cannot be stored as typed) or imported to be fixed (fix: the live
     * checks of LibIssueService), on the same fields. The total budget is a
     * LIB check: the row is ready.
     */
    public function test_every_row_rule_matches_the_single_add(): void
    {
        $base = ['category_type' => 'MOOE', 'cost_type' => 'Direct', 'expense_group' => 'Traveling Expenses', 'expense_subgroup' => null,
            'line_item_name' => 'Fare', 'quantity' => '2', 'rate' => '1,500.50', 'rate_period' => 'month', 'periods' => '3', 'implementing_agency_amount' => null];
        $cases = [
            'ok' => [],
            'counterpart' => ['implementing_agency_amount' => '1,000.00'],
            'rate 0 with counterpart' => ['rate' => '0', 'implementing_agency_amount' => '500'],
            'rate 0 alone' => ['rate' => '0'],
            'one time' => ['rate_period' => null, 'periods' => null],
            'one time with periods' => ['rate_period' => null, 'periods' => '4'],
            'monthly without periods' => ['periods' => null],
            'quantity 0' => ['quantity' => '0'],
            'quantity too big' => ['quantity' => '10000'],
            'quantity decimal' => ['quantity' => '1.5'],
            'quantity blank' => ['quantity' => ''],
            'rate blank' => ['rate' => ''],
            'rate three decimals' => ['rate' => '1.234'],
            'rate negative' => ['rate' => '-5'],
            'rate too big' => ['rate' => '100,000,000.00'],
            'periods 121' => ['periods' => '121'],
            'counterpart negative' => ['implementing_agency_amount' => '-1'],
            'item blank' => ['line_item_name' => ''],
            'item too long' => ['line_item_name' => str_repeat('a', 151)],
            'category' => ['category_type' => 'CO'],
            'cost type' => ['cost_type' => 'Other'],
            'over budget' => ['quantity' => '1', 'rate' => '500,000.01', 'rate_period' => null, 'periods' => null],
            'same name as saved' => ['category_type' => 'MOOE', 'expense_group' => 'Supplies', 'line_item_name' => 'Supplies', 'cost_type' => null],
            'other group' => ['expense_group' => 'Representation Expenses'],
        ];
        // Refused by the single add, imported by the file and shown red.
        $fix = ['rate 0 alone', 'one time with periods', 'monthly without periods', 'quantity 0', 'quantity too big',
            'rate too big', 'periods 121', 'same name as saved'];
        // Refused by the single add, ready in the file (the LIB check on submit).
        $libCheck = ['over budget'];
        $paid = ['month' => 'Monthly', 'quarter' => 'Quarterly'];
        $field = ['category_type' => 'category', 'cost_type' => 'cost_type', 'expense_group' => 'expense_group', 'expense_subgroup' => 'sub_group',
            'line_item_name' => 'item', 'quantity' => 'quantity', 'rate' => 'rate', 'rate_period' => 'paid', 'periods' => 'periods',
            'implementing_agency_amount' => 'msu_counterpart', 'funder_amount' => 'budget', 'allocated_amount' => 'budget'];

        // One file (one name per case, so the rows do not clash), then each case through the single add.
        $rows = [];
        $lines = [];
        foreach (array_keys($cases) as $i => $label) {
            $row = array_merge($base, ['line_item_name' => "Fare {$i}"], $cases[$label]);
            $group = $row['expense_group'] === 'Representation Expenses' || $row['expense_group'] === 'Supplies' ? 'Other: ' . $row['expense_group'] : $row['expense_group'];
            $cells = [$row['category_type'], $row['cost_type'], $group, $row['expense_subgroup'], $row['line_item_name'], $row['quantity'],
                $row['rate'], $row['rate_period'] ? $paid[$row['rate_period']] : 'One time', $row['periods'], $row['implementing_agency_amount']];
            $lines[] = implode(',', array_map(fn ($cell) => '"' . str_replace('"', '""', (string) $cell) . '"', $cells));
            $rows[$label] = $row;
        }
        $previews = $this->preview($this->csv($lines))->assertOk()->json('rows');

        foreach (array_keys($cases) as $i => $label) {
            $row = $rows[$label];
            $preview = $previews[$i];
            $single = $this->postJson("/api/projects/{$this->project->id}/line-items", array_filter($row, fn ($value) => $value !== null));

            if ($single->status() === 201) {
                $this->assertSame('ok', $preview['status'], "{$label}: the single add accepts it");
                $this->assertEquals($single->json('line_item.funder_amount'), $preview['funder_amount'], "{$label}: same funder share");
                $this->assertEquals($single->json('line_item.implementing_agency_amount'), $preview['implementing_agency_amount'], "{$label}: same counterpart");
                AuditLogger::muted(fn () => LibCategory::whereKey($single->json('line_item.id'))->delete());
            } else {
                $single->assertStatus(422);
                if (in_array($label, $libCheck, true)) {
                    $this->assertSame('ok', $preview['status'], "{$label}: a LIB check, the row is ready");
                    continue;
                }
                $this->assertSame(in_array($label, $fix, true) ? 'fix' : 'error', $preview['status'], "{$label}: the single add refuses it");
                $columns = array_column($preview['errors'], 'column');
                $expected = array_map(fn ($key) => $field[$key] ?? $key, array_keys($single->json('errors')));
                $this->assertSame([], array_values(array_diff($expected, $columns)), "{$label}: same fields refused");
            }
        }
        $this->assertSame(1, $this->itemCount());
    }

    public function test_an_unknown_group_gets_a_did_you_mean_and_other_is_allowed(): void
    {
        $rows = $this->preview($this->csv([
            'MOOE,,Travelling Expense,,Fare,1,100,,,',
            'MOOE,,Supplies and Materials Expenses,Office Supply,Paper,1,100,,,',
            'MOOE,,Utilities,Water,Water bill,1,100,,,',
            'PS,,Honoraria,,Consultant,1,100,,,',
            'MOOE,,Other: Representation Expenses,Other: Meals,Snacks,1,100,,,',
            'MOOE,,honoraria,,Speaker,1,100,,,',
        ]))->assertOk()->json('rows');

        $this->assertSame('error', $rows[0]['status']);
        $this->assertSame('Traveling Expenses', $rows[0]['suggestions']['expense_group']);
        $this->assertStringContainsString('Did you mean "Traveling Expenses"?', $rows[0]['errors'][0]['message']);
        $this->assertSame('Office Supplies Expenses', $rows[1]['suggestions']['sub_group']);
        $this->assertStringContainsString('no standard sub-groups', $rows[2]['errors'][0]['message']);
        $this->assertSame('ok', $rows[3]['status']);
        $this->assertSame('ok', $rows[4]['status']);
        $this->assertSame(['Representation Expenses', 'Meals'], [$rows[4]['values']['expense_group'], $rows[4]['values']['sub_group']]);
        // Honoraria is a PS group: under MOOE it needs "Other:".
        $this->assertSame('error', $rows[5]['status']);
        $this->assertSame('expense_group', $rows[5]['errors'][0]['column']);
    }

    public function test_formula_cells_are_refused_but_signed_numbers_reach_the_number_rules(): void
    {
        $rows = $this->preview($this->csv([
            'MOOE,,Utilities,,"=HYPERLINK(""http://x"",""a"")",1,100,,,',
            'MOOE,,Utilities,,@SUM(A1),1,100,,,',
            'MOOE,,Utilities,,+cmd,1,100,,,',
            'MOOE,,Utilities,,-2+3,1,100,,,',
            "MOOE,,Utilities,,\"\tTabbed\",1,100,,,",
            'MOOE,,=Utilities,,Water,1,100,,,',
            'MOOE,,Utilities,,Rate formula,1,=1+1,,,',
            'MOOE,,Utilities,,Negative rate,1,-5,,,',
            'MOOE,,Utilities,,Plus rate,1,"+1,500.00",,,',
        ]))->assertOk()->json('rows');

        foreach (range(0, 6) as $i) {
            $this->assertSame('error', $rows[$i]['status'], "row {$i}");
            $this->assertContains(FormBImportService::FORMULA_MESSAGE, array_column($rows[$i]['errors'], 'message'), "row {$i}");
        }
        $this->assertSame([['column' => 'rate', 'message' => 'The rate cannot be negative.']], $rows[7]['errors']);
        $this->assertNotContains(FormBImportService::FORMULA_MESSAGE, array_column($rows[8]['errors'], 'message'));
        $this->assertSame(1, $this->itemCount());
    }

    // ---------------------------------------------------------------- preview and import

    public function test_the_preview_saves_nothing_and_returns_the_totals(): void
    {
        AuditLogger::muted(fn () => $this->project->update(['funding_agency_amount' => 600000]));
        $audits = AuditTrail::count();

        $this->preview($this->csv([
            'PS,Direct,Honoraria,,Project Leader,1,"₱8,800.00",Monthly,12,"1,000"',
            'MOOE,,Utilities,,Electricity,1,abc,,,',
        ]))->assertOk()
            ->assertJsonPath('file.name', 'form-b.csv')
            ->assertJsonPath('file.rows', 2)
            ->assertJsonPath('counts.ready', 1)
            ->assertJsonPath('counts.errors', 1)
            ->assertJsonPath('totals.ready.funder', 105600)
            ->assertJsonPath('totals.ready.counterpart', 1000)
            ->assertJsonPath('totals.after.allocated', 606600)
            ->assertJsonPath('totals.after.count', 2)
            ->assertJsonPath('totals.grant', 600000)
            ->assertJsonPath('totals.total_budget', 1000000)
            ->assertJsonPath('rows.0.computation', 'One (1) Project Leader @ ₱8,800.00/mo. x 12 mos.');

        $this->assertSame(1, $this->itemCount());
        $this->assertSame($audits, AuditTrail::count());
    }

    public function test_the_import_checks_the_file_again_and_adds_the_rows_that_can_be_saved_with_one_audit_entry(): void
    {
        $file = fn () => $this->csv([
            'MOOE,,Utilities,,Electricity,1,"200,000.00",,,',
            'MOOE,,Utilities,,Water,1,"200,000.00",,,',
            'MOOE,,Utilities,,Broken,1,abc,,,',
        ], self::HEADER, 'budget 2026.csv');
        $this->preview($file())->assertJsonPath('counts.ready', 2)->assertJsonPath('counts.fix', 0);

        // Between the preview and the import, a line item named Water is
        // added: the Water row now needs fixing, and is still imported.
        $this->postJson("/api/projects/{$this->project->id}/line-items", [
            'category_type' => 'MOOE', 'expense_group' => 'Utilities', 'line_item_name' => 'Water', 'quantity' => 1, 'rate' => 150000,
        ])->assertCreated();
        $audits = AuditTrail::count();

        // Rows sent back by the browser are never read.
        $this->import($file(), ['rows' => [['item' => 'Injected', 'funder_amount' => 1]]])
            ->assertCreated()
            ->assertJsonPath('imported', 2)
            ->assertJsonPath('need_fixing', 1)
            ->assertJsonPath('skipped', 1)
            ->assertJsonPath('mode', 'add')
            ->assertJsonPath('message', 'Imported 2 line items (1 needs fixing).');

        $this->assertSame(['Electricity', 'Supplies', 'Water', 'Water'], LibCategory::where('project_id', $this->project->id)->orderBy('line_item_name')->pluck('line_item_name')->all());
        $this->assertSame($audits + 1, AuditTrail::count());
        $entry = AuditTrail::latest('id')->first();
        $this->assertSame(['imported', 'Project', 'Form B imported (add): 2 rows from budget 2026.csv (1 need fixing)'], [$entry->action, $entry->model_type, $entry->reason]);
        $this->assertSame((int) $this->project->id, (int) $entry->project_id);
        $this->assertSame('add', $entry->new_values['mode']);
        $this->assertSame(1, $entry->new_values['rows_need_fixing']);

        // Nothing that can be saved: nothing saved, no entry.
        $this->import($this->csv(['MOOE,,Utilities,,Broken,1,abc,,,']))->assertStatus(422)->assertJsonValidationErrors(['file']);
        $this->assertSame($audits + 1, AuditTrail::count());
    }

    public function test_the_import_is_one_transaction(): void
    {
        $created = 0;
        LibCategory::creating(function () use (&$created) {
            if (++$created === 2) {
                throw new \RuntimeException('Database failure on the second row.');
            }
        });
        $audits = AuditTrail::count();

        $this->import($this->csv([
            'MOOE,,Utilities,,Electricity,1,100,,,',
            'MOOE,,Utilities,,Water,1,100,,,',
        ]))->assertStatus(500);

        $this->assertSame(1, $this->itemCount());
        $this->assertSame($audits, AuditTrail::count());
    }

    public function test_a_row_repeated_in_the_file_marks_both_rows_like_the_lib_will(): void
    {
        $file = fn () => $this->csv([
            'MOOE,,Utilities,,Electricity,1,100,,,',
            'MOOE,,Utilities,,Water,1,100,,,',
            'MOOE,,utilities,,electricity,1,100,,,',
        ]);
        $preview = $this->preview($file())->assertJsonPath('counts.fix', 2)->assertJsonPath('counts.draft_fix', 0);
        $rows = $preview->json('rows');
        $this->assertSame(['fix', 'ok', 'fix'], array_column($rows, 'status'));
        $duplicate = ['column' => 'item', 'message' => 'Same name as another MOOE line item in this group. Rename or remove one.', 'code' => 'duplicate_name'];
        $this->assertSame($duplicate, $rows[0]['errors'][0]);
        $this->assertSame($duplicate, $rows[2]['errors'][0]);

        // The same count in the LIB after the import.
        $this->import($file())->assertCreated()->assertJsonPath('need_fixing', 2);
        $this->getJson("/api/projects/{$this->project->id}/lib")->assertJsonPath('form_b.issue_count', 2);
    }

    public function test_a_row_with_the_name_of_a_draft_item_says_so_and_counts_that_item(): void
    {
        // The fixture "Supplies" (MOOE, group = its name) is in the draft.
        $file = fn () => $this->csv([
            'MOOE,,Other: Supplies,,Supplies,1,100,,,',
            'MOOE,,Utilities,,Water,1,100,,,',
        ]);
        $rows = $this->preview($file())
            ->assertJsonPath('counts.fix', 1)
            ->assertJsonPath('counts.duplicates_saved', 1)
            ->assertJsonPath('counts.draft_fix', 1)
            ->json('rows');
        $this->assertSame(['fix', 'ok'], array_column($rows, 'status'));
        $this->assertSame('Same name as a MOOE line item already in the draft, in this group. Rename or remove one.', $rows[0]['errors'][0]['message']);

        // Replace: the draft's names do not count.
        $this->post($this->url(), ['file' => $file(), 'mode' => 'replace'], ['Accept' => 'application/json'])
            ->assertOk()->assertJsonPath('counts.fix', 0)->assertJsonPath('counts.draft_fix', 0);

        // Add: the LIB has one more red row than the preview's "need fixing", the draft item.
        $this->import($file())->assertCreated()->assertJsonPath('need_fixing', 1);
        $this->getJson("/api/projects/{$this->project->id}/lib")->assertJsonPath('form_b.issue_count', 2);
    }

    public function test_both_endpoints_are_rate_limited_per_user(): void
    {
        $file = fn () => $this->csv(['MOOE,,Utilities,,Electricity,1,100,,,']);
        for ($i = 0; $i < 20; $i++) {
            $this->preview($file())->assertOk();
        }
        $this->preview($file())->assertStatus(429);
        $this->get("/api/projects/{$this->project->id}/line-items/import-template")->assertStatus(429);
    }
}

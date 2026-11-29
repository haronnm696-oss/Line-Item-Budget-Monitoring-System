<?php

namespace Tests\Feature;

use App\Models\LibCategory;
use App\Models\Project;
use App\Services\AuditLogger;
use App\Support\Csv;
use App\Support\ExpenseGroups;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Feature\Concerns\BuildsExpenseWorkflow;
use Tests\TestCase;

/**
 * The Add / Edit line item dialog's rules, enforced by the server: the
 * funder share is always quantity x rate x periods (a client's funder or
 * allocated amount is ignored), ranges, Paid vs periods, standard or
 * "Other" groups, plain one-line text, and safe CSV cells.
 */
class LineItemDialogRulesTest extends TestCase
{
    use RefreshDatabase;
    use BuildsExpenseWorkflow;

    protected function setUp(): void
    {
        parent::setUp();
        $this->buildWorkflowFixtures();
        // Budget 1,000,000; the fixture line item (Supplies) has 500,000.
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_DRAFT]));
        $this->actingAs($this->projectLeader);
    }

    private function url(): string
    {
        return "/api/projects/{$this->project->id}/line-items";
    }

    private function item(array $overrides = []): array
    {
        return array_merge([
            'category_type' => 'PS', 'cost_type' => 'Direct', 'expense_group' => 'Honoraria',
            'line_item_name' => 'Project Leader', 'quantity' => 1, 'rate' => '8,800.00',
            'rate_period' => 'month', 'periods' => 12,
        ], $overrides);
    }

    public function test_the_server_computes_the_amounts_and_ignores_a_client_funder_amount(): void
    {
        $item = $this->postJson($this->url(), $this->item([
            'implementing_agency_amount' => '1,000.00',
            'funder_amount' => 999999, 'allocated_amount' => 1, // ignored
        ]))->assertCreated()
            ->assertJsonPath('line_item.funder_amount', 105600)
            ->assertJsonPath('line_item.implementing_agency_amount', 1000)
            ->assertJsonPath('line_item.allocated', 106600)
            ->json('line_item');
        $row = LibCategory::findOrFail($item['id']);
        $this->assertSame(['105600.00', '106600.00', 'Project Leader'], [(string) $row->funder_amount, (string) $row->allocated_amount, $row->unit_description]);

        // An edit that sends only a funder or allocated amount changes nothing.
        $this->patchJson("/api/line-items/{$item['id']}", ['funder_amount' => 1, 'allocated_amount' => 2])->assertOk()
            ->assertJsonPath('line_item.funder_amount', 105600)->assertJsonPath('line_item.allocated', 106600);
        // Changing a computation field recomputes from the stored values.
        $this->patchJson("/api/line-items/{$item['id']}", ['periods' => 6, 'funder_amount' => 1])->assertOk()
            ->assertJsonPath('line_item.funder_amount', 52800)->assertJsonPath('line_item.allocated', 53800);
        // One time stores no periods.
        $this->patchJson("/api/line-items/{$item['id']}", ['rate_period' => null, 'periods' => null, 'quantity' => 2, 'rate' => 40000])->assertOk()
            ->assertJsonPath('line_item.funder_amount', 80000);
        $this->assertNull(LibCategory::findOrFail($item['id'])->periods);
    }

    public function test_ranges_are_enforced(): void
    {
        $cases = [
            ['quantity', 0], ['quantity', 10000], ['quantity', 1.5], ['quantity', null],
            ['rate', 0], ['rate', '100,000,000.00'], ['rate', '1.234'], ['rate', -5], ['rate', null],
            ['periods', 0], ['periods', 121], ['periods', 2.5],
            ['implementing_agency_amount', -1], ['implementing_agency_amount', '1.001'],
            ['category_type', 'CO'], ['cost_type', 'Other'], ['rate_period', 'year'],
            ['line_item_name', str_repeat('a', 151)], ['line_item_name', null],
        ];
        foreach ($cases as [$field, $value]) {
            $this->postJson($this->url(), $this->item([$field => $value]))->assertStatus(422)->assertJsonValidationErrors([$field]);
        }
        $this->assertSame(1, LibCategory::where('project_id', $this->project->id)->count());

        // The edges are fine: 9,999 x ₱1.00, 120 quarters x ₱0.01.
        $this->postJson($this->url(), $this->item(['line_item_name' => 'A', 'quantity' => 9999, 'rate' => 1, 'rate_period' => null, 'periods' => null]))->assertCreated();
        $this->postJson($this->url(), $this->item(['line_item_name' => 'B', 'rate' => '0.01', 'rate_period' => 'quarter', 'periods' => 120]))->assertCreated()
            ->assertJsonPath('line_item.funder_amount', 1.2);
        $this->postJson($this->url(), $this->item(['line_item_name' => str_repeat('n', 150), 'rate' => 1, 'periods' => 1]))->assertCreated();
    }

    public function test_a_counterpart_only_item_has_a_zero_rate_but_never_both_shares_zero(): void
    {
        // Utilities funded only by MSU: rate ₱0 with a counterpart.
        $utilities = $this->item([
            'category_type' => 'MOOE', 'expense_group' => 'Utilities', 'line_item_name' => 'Electricity and water',
            'rate' => '0', 'rate_period' => null, 'periods' => null, 'implementing_agency_amount' => '24,000.00',
            'funder_amount' => 5000, // ignored
        ]);
        $id = $this->postJson($this->url(), $utilities)->assertCreated()
            ->assertJsonPath('line_item.funder_amount', 0)
            ->assertJsonPath('line_item.implementing_agency_amount', 24000)
            ->assertJsonPath('line_item.allocated', 24000)
            ->json('line_item.id');

        // Both zero is refused, on adding and on editing.
        $message = 'Enter a rate or an MSU counterpart funding amount.';
        $this->postJson($this->url(), array_merge($utilities, ['line_item_name' => 'Water', 'implementing_agency_amount' => 0]))
            ->assertStatus(422)->assertJsonPath('errors.rate.0', $message);
        $this->postJson($this->url(), array_merge($utilities, ['line_item_name' => 'Water', 'implementing_agency_amount' => null]))
            ->assertStatus(422)->assertJsonPath('errors.rate.0', $message);
        $this->patchJson("/api/line-items/{$id}", ['implementing_agency_amount' => 0])
            ->assertStatus(422)->assertJsonPath('errors.implementing_agency_amount.0', $message);
        $this->assertSame('24000.00', (string) LibCategory::findOrFail($id)->implementing_agency_amount);

        // A rate above zero makes it a funder item again; a negative rate never fits.
        $this->patchJson("/api/line-items/{$id}", ['rate' => 1000, 'implementing_agency_amount' => 0])->assertOk()
            ->assertJsonPath('line_item.funder_amount', 1000)->assertJsonPath('line_item.allocated', 1000);
        $this->postJson($this->url(), array_merge($utilities, ['line_item_name' => 'Water', 'rate' => -1]))
            ->assertStatus(422)->assertJsonValidationErrors(['rate']);
    }

    public function test_periods_must_match_how_it_is_paid(): void
    {
        // Monthly / quarterly need the number of periods.
        $this->postJson($this->url(), $this->item(['periods' => null]))->assertStatus(422)->assertJsonValidationErrors(['periods']);
        $this->postJson($this->url(), $this->item(['rate_period' => 'quarter', 'periods' => null]))->assertStatus(422)->assertJsonValidationErrors(['periods']);
        // One time is 1: more periods are refused.
        $this->postJson($this->url(), $this->item(['rate_period' => null, 'periods' => 3]))->assertStatus(422)->assertJsonValidationErrors(['periods']);
        $this->postJson($this->url(), $this->item(['rate_period' => null, 'periods' => 1]))->assertCreated()->assertJsonPath('line_item.funder_amount', 8800);

        // An edit is checked with the stored values: dropping Paid to one time on a 12-month item.
        $id = $this->postJson($this->url(), $this->item(['line_item_name' => 'Staff']))->assertCreated()->json('line_item.id');
        $this->patchJson("/api/line-items/{$id}", ['rate_period' => null])->assertStatus(422)->assertJsonValidationErrors(['periods']);
        // A legacy line item without a computation needs one before its amounts change.
        $this->patchJson("/api/line-items/{$this->lineItem->id}", ['implementing_agency_amount' => 10])->assertStatus(422)->assertJsonValidationErrors(['quantity', 'rate']);
        // ...but its name and group can still change.
        $this->patchJson("/api/line-items/{$this->lineItem->id}", ['line_item_name' => 'Laboratory supplies'])->assertOk()->assertJsonPath('line_item.allocated', 500000);
    }

    public function test_groups_are_standard_or_other_text_and_text_is_plain(): void
    {
        // Standard groups typed in another case get the list's spelling.
        $this->postJson($this->url(), $this->item(['category_type' => 'MOOE', 'expense_group' => 'supplies and materials expenses', 'expense_subgroup' => 'office supplies expenses', 'line_item_name' => 'Bond paper']))
            ->assertCreated()->assertJsonPath('line_item.group', 'Supplies and Materials Expenses')->assertJsonPath('line_item.subgroup', 'Office Supplies Expenses');
        // "Other" text up to 80 characters, trimmed.
        $this->postJson($this->url(), $this->item(['category_type' => 'MOOE', 'expense_group' => '  ' . str_repeat('g', 80) . '  ', 'expense_subgroup' => 'Fuel, Oil and Lubricants', 'line_item_name' => '  Gasoline  ']))
            ->assertCreated()->assertJsonPath('line_item.group', str_repeat('g', 80))->assertJsonPath('line_item.name', 'Gasoline');
        $this->postJson($this->url(), $this->item(['expense_group' => str_repeat('g', 81)]))->assertStatus(422)->assertJsonValidationErrors(['expense_group']);
        $this->postJson($this->url(), $this->item(['expense_subgroup' => str_repeat('s', 81)]))->assertStatus(422)->assertJsonValidationErrors(['expense_subgroup']);
        $this->postJson($this->url(), $this->item(['expense_group' => null]))->assertStatus(422)->assertJsonValidationErrors(['expense_group']);

        // Control and bidirectional override characters are refused.
        foreach (["Project\nLeader", "Project\tLeader", "Lea\u{0000}der", "Leader\u{202E}gpj.exe"] as $name) {
            $this->postJson($this->url(), $this->item(['line_item_name' => $name]))->assertStatus(422)->assertJsonValidationErrors(['line_item_name']);
        }
        $this->postJson($this->url(), $this->item(['expense_group' => "Hono\x07raria"]))->assertStatus(422)->assertJsonValidationErrors(['expense_group']);

        // The dialog gets the one standard list.
        $this->getJson("/api/projects/{$this->project->id}/lib")->assertOk()
            ->assertJsonPath('setup.expense_groups', json_decode(json_encode(ExpenseGroups::toArray()), true));
    }

    public function test_only_the_project_leader_edits_and_only_while_draft_or_returned(): void
    {
        foreach ([$this->programLeader, $this->assistant, $this->finance, $this->outsider] as $user) {
            $this->actingAs($user)->postJson($this->url(), $this->item())->assertForbidden();
        }
        AuditLogger::muted(fn () => $this->project->update(['lib_status' => Project::LIB_SUBMITTED]));
        $this->actingAs($this->projectLeader)->postJson($this->url(), $this->item())->assertStatus(422)->assertJsonValidationErrors(['lib']);
        $this->assertSame(1, LibCategory::where('project_id', $this->project->id)->count());
    }

    public function test_the_read_only_check_lists_older_line_items_that_do_not_fit(): void
    {
        $fits = $this->postJson($this->url(), $this->item())->assertCreated()->json('line_item.id');
        $oneTime = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'MOOE', 'expense_group' => 'Supplies and Materials Expenses',
            'line_item_name' => 'Tablets', 'quantity' => 2, 'rate' => 1000, 'periods' => 5, 'funder_amount' => 10000,
        ]));
        // Counterpart only: saved by the dialog (1 x ₱0.00), or older with no computation.
        $counterpartOnly = $this->postJson($this->url(), $this->item([
            'category_type' => 'MOOE', 'expense_group' => 'Utilities', 'line_item_name' => 'Electricity',
            'rate' => 0, 'rate_period' => null, 'periods' => null, 'implementing_agency_amount' => 2000,
        ]))->assertCreated()->json('line_item.id');
        $olderCounterpartOnly = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'MOOE', 'expense_group' => 'Utilities',
            'line_item_name' => 'Water', 'implementing_agency_amount' => 1000, 'funder_amount' => 0,
        ]));
        $bothZero = AuditLogger::muted(fn () => LibCategory::create([
            'project_id' => $this->project->id, 'category_type' => 'MOOE', 'expense_group' => 'Utilities',
            'line_item_name' => 'Internet', 'quantity' => 1, 'rate' => 0, 'implementing_agency_amount' => 0, 'funder_amount' => 0,
        ]));
        $before = LibCategory::orderBy('id')->get()->toArray();

        $rows = collect(\App\Console\Commands\CheckLineItemRules::problems())->keyBy('id');
        $this->assertFalse($rows->has($counterpartOnly));
        $this->assertFalse($rows->has($olderCounterpartOnly->id));
        $this->assertSame(['funder share and counterpart are both ₱0'], $rows[$bothZero->id]['problems']);
        $this->assertSame(['no computation (amount was typed)'], $rows[$this->lineItem->id]['problems']); // the fixture's typed 500,000
        $this->assertStringStartsWith('periods: A one-time item is paid once', $rows[$oneTime->id]['problems'][0]);
        $this->assertFalse($rows->has($fits));
        $this->artisan('lib:check-line-item-rules')->assertExitCode(0);
        $this->assertSame($before, LibCategory::orderBy('id')->get()->toArray()); // changes nothing
    }

    public function test_csv_cells_cannot_start_a_formula(): void
    {
        foreach (['=HYPERLINK("http://x")' => "'=HYPERLINK(\"\"http://x\"\")", '+cmd' => "'+cmd", '-2+3' => "'-2+3", '@SUM(A1)' => "'@SUM(A1)", "\tx" => "'\tx", '  =1+1' => "'  =1+1"] as $text => $cell) {
            $expected = str_contains($text, '"') ? '"' . $cell . '"' : $cell;
            $this->assertSame($expected, Csv::cell($text), $text);
        }
        // Plain numbers and ordinary text stay as they are.
        $this->assertSame('-1500.00', Csv::cell('-1500.00'));
        $this->assertSame('-1500.5', Csv::cell(-1500.5));
        $this->assertSame('Project Leader', Csv::cell('Project Leader'));
        $this->assertSame('a-b', Csv::cell('a-b'));
    }

    public function test_the_form_b_csv_guards_line_item_text(): void
    {
        $this->postJson($this->url(), $this->item(['line_item_name' => '=HYPERLINK("http://evil.test","x")', 'expense_group' => '@Honoraria', 'expense_subgroup' => '=1+1']))->assertCreated();
        $csv = $this->actingAs($this->programLeader)->get("/api/projects/{$this->project->id}/reports/form-b")->assertOk()->getContent();

        $this->assertMatchesRegularExpression("/^' *@Honoraria\r$/m", $csv);
        $this->assertMatchesRegularExpression("/^' *=1\+1\r$/m", $csv);
        // No cell of the export can run as a formula.
        foreach (explode("\r\n", substr($csv, 3)) as $line) {
            foreach (str_getcsv($line) as $cell) {
                if (! preg_match('/^-?\d+(\.\d+)?$/', (string) $cell)) {
                    $this->assertDoesNotMatchRegularExpression('/^\s*[=+\-@]/', (string) $cell, $line);
                }
            }
        }
    }
}
